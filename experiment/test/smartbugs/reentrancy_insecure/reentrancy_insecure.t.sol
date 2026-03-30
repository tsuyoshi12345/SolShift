// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/reentrancy_insecure/reentrancy_insecure.upgraded.sol";
import "../../../src/smartbugs/reentrancy_insecure/Reentrancy_insecure_Attacker.sol";

contract Test_reentrancy_insecure is SnapshotHelper {
    Reentrancy_insecure public upgraded;
    IReentrancy_insecure public original;
    Reentrancy_insecure_Attacker public attackerUpgraded;
    Reentrancy_insecure_Attacker public attackerOriginal;

    address victim = makeAddr("victim");

    string private _configToml = vm.readFile("src/smartbugs/reentrancy_insecure/config.toml");
    uint256 VICTIM_DEPOSIT;
    uint256 ATTACK_AMOUNT;

    function setUp() public {
        // Load test parameters from config.toml
        VICTIM_DEPOSIT = vm.parseTomlUint(_configToml, ".test.victim_deposit_finney") * 1e15;
        ATTACK_AMOUNT = vm.parseTomlUint(_configToml, ".test.attack_amount_finney") * 1e15;

        // Deploy upgraded (0.8.x) version
        upgraded = new Reentrancy_insecure();

        // Deploy original (0.4.x) version via artifact
        address originalAddr = deployCode("src/smartbugs/reentrancy_insecure/reentrancy_insecure.original.sol:Reentrancy_insecure");
        original = IReentrancy_insecure(originalAddr);

        // Victim deposits ETH
        vm.deal(victim, 100 ether);

        vm.prank(victim);
        upgraded.deposit{value: VICTIM_DEPOSIT}();

        vm.prank(victim);
        original.deposit{value: VICTIM_DEPOSIT}();

        uint256 maxAttacks = vm.parseTomlUint(_configToml, ".test.max_attacks");

        // Deploy attacker contracts
        attackerUpgraded = new Reentrancy_insecure_Attacker(address(upgraded), maxAttacks);
        attackerOriginal = new Reentrancy_insecure_Attacker(address(original), maxAttacks);
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        vm.deal(address(attackerOriginal), ATTACK_AMOUNT);

        // Initial
        uint256 contractInitial = address(original).balance;
        uint256 attackerInitial = address(attackerOriginal).balance;

        attackerOriginal.deposit();

        // Before
        uint256 contractBefore = address(original).balance;
        uint256 attackerBefore = address(attackerOriginal).balance;

        attackerOriginal.triggerAttack();

        // results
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
    function test_AttackAlsoSucceeds_OnUpgraded() public {
        vm.deal(address(attackerUpgraded), ATTACK_AMOUNT);

        // Initial
        uint256 contractInitial = address(upgraded).balance;
        uint256 attackerInitial = address(attackerUpgraded).balance;

        attackerUpgraded.deposit();

        // Before
        uint256 contractBefore = address(upgraded).balance;
        uint256 attackerBefore = address(attackerUpgraded).balance;

        attackerUpgraded.triggerAttack();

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

        assertGt(
            address(attackerUpgraded).balance,
            ATTACK_AMOUNT,
            "Attack should still succeed on upgraded (no overflow protection)"
        );
    }
}
