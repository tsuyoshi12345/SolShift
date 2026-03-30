// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/etherstore/etherstore.upgraded.sol";
import "../../../src/smartbugs/etherstore/EtherStore_Attacker.sol";

contract Test_etherstore is SnapshotHelper {
    EtherStore public upgraded;
    IEtherStore public original;
    EtherStore_Attacker public attackerUpgraded;
    EtherStore_Attacker public attackerOriginal;

    address victim = makeAddr("victim");

    string private _configToml = vm.readFile("src/smartbugs/etherstore/config.toml");
    uint256 VICTIM_DEPOSIT;
    uint256 ATTACK_AMOUNT;

    function setUp() public {
        // Load test parameters from config.toml
        VICTIM_DEPOSIT = vm.parseTomlUint(_configToml, ".test.victim_deposit_finney") * 1e15;
        ATTACK_AMOUNT = vm.parseTomlUint(_configToml, ".test.attack_amount_finney") * 1e15;

        // Deploy upgraded (0.8.x) version
        upgraded = new EtherStore();

        // Deploy original (0.4.x) version via artifact
        address originalAddr = deployCode("src/smartbugs/etherstore/etherstore.original.sol:EtherStore");
        original = IEtherStore(originalAddr);

        // Victim deposits ETH
        vm.deal(victim, 100 ether);

        vm.prank(victim);
        upgraded.depositFunds{value: VICTIM_DEPOSIT}();

        vm.prank(victim);
        original.depositFunds{value: VICTIM_DEPOSIT}();

        // Skip timelock (timestamp and block number)
        vm.warp(block.timestamp + 2 weeks);
        vm.roll(block.number + 1);

        uint256 maxAttacks = vm.parseTomlUint(_configToml, ".test.max_attacks");

        // Deploy attacker contracts
        attackerUpgraded = new EtherStore_Attacker(address(upgraded), maxAttacks);
        attackerOriginal = new EtherStore_Attacker(address(original), maxAttacks);
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        vm.deal(address(attackerOriginal), ATTACK_AMOUNT);

        // Initial
        uint256 contractInitial = address(original).balance;
        uint256 attackerInitial = address(attackerOriginal).balance;
        uint256 getterInitial = original.balances(address(attackerOriginal));

        attackerOriginal.deposit();

        vm.warp(block.timestamp + 1);
        vm.roll(block.number + 1);

        // Before
        uint256 contractBefore = address(original).balance;
        uint256 attackerBefore = address(attackerOriginal).balance;
        uint256 getterBefore = original.balances(address(attackerOriginal));

        attackerOriginal.triggerAttack();

        // === results
        _emitEvidenceTriple(
            "Victim_balance",
            contractInitial,
            contractBefore,
            address(original).balance
        );
        _emitEvidenceTriple(
            "Attacker_balance",
            attackerInitial,
            attackerBefore,
            address(attackerOriginal).balance
        );
        _emitEvidenceTriple("Victim_balances[Attacker]", getterInitial, getterBefore, original.balances(address(attackerOriginal)));

        assertGt(
            address(attackerOriginal).balance,
            ATTACK_AMOUNT,
            "Attack should steal more than deposited"
        );
        assertLt(
            address(original).balance,
            contractBefore,
            "Original contract should lose ETH"
        );
    }

    /// @notice 0.8.x
    function test_AttackFails_OnUpgraded() public {
        vm.deal(address(attackerUpgraded), ATTACK_AMOUNT);

        // Initial
        uint256 contractInitial = address(upgraded).balance;
        uint256 attackerInitial = address(attackerUpgraded).balance;
        uint256 getterInitial = upgraded.balances(address(attackerUpgraded));

        attackerUpgraded.deposit();

        vm.warp(block.timestamp + 1);
        vm.roll(block.number + 1);

        // Before
        uint256 contractBefore = address(upgraded).balance;
        uint256 attackerBefore = address(attackerUpgraded).balance;
        uint256 getterBefore = upgraded.balances(address(attackerUpgraded));

        try attackerUpgraded.triggerAttack() {
            // Attack didn't revert (low-level call absorbed the panic)
            // Verify attacker did NOT steal victim funds.
            assertLe(
                address(attackerUpgraded).balance,
                attackerInitial + ATTACK_AMOUNT,
                "Attacker should not profit from upgraded version"
            );
            assertGe(
                address(upgraded).balance,
                contractInitial,
                "Upgraded contract should not lose ETH"
            );
        } catch {
            // Attack reverted entirely (e.g., require(res) pattern)
            // This is also a valid protection outcome
        }

        // results
        _emitEvidenceTriple(
            "Victim_balance",
            contractInitial,
            contractBefore,
            address(upgraded).balance
        );
        _emitEvidenceTriple(
            "Attacker_balance",
            attackerInitial,
            attackerBefore,
            address(attackerUpgraded).balance
        );
        _emitEvidenceTriple("Victim_balances[Attacker]", getterInitial, getterBefore, upgraded.balances(address(attackerUpgraded)));

    }
}
