// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/reentrancy_simple/reentrancy_simple.upgraded.sol";
import "../../../src/smartbugs/reentrancy_simple/Reentrance_Attacker.sol";

contract Test_reentrancy_simple is SnapshotHelper {
    Reentrance public upgraded;
    IReentrance public original;
    Reentrance_Attacker public attackerUpgraded;
    Reentrance_Attacker public attackerOriginal;

    address victim = makeAddr("victim");

    string private _configToml = vm.readFile("src/smartbugs/reentrancy_simple/config.toml");
    uint256 VICTIM_DEPOSIT;
    uint256 ATTACK_AMOUNT;

    function setUp() public {
        // Load test parameters from config.toml
        VICTIM_DEPOSIT = vm.parseTomlUint(_configToml, ".test.victim_deposit_finney") * 1e15;
        ATTACK_AMOUNT = vm.parseTomlUint(_configToml, ".test.attack_amount_finney") * 1e15;

        // Deploy upgraded (0.8.x) version
        upgraded = new Reentrance();

        // Deploy original (0.4.x) version via artifact
        address originalAddr = deployCode("src/smartbugs/reentrancy_simple/reentrancy_simple.original.sol:Reentrance");
        original = IReentrance(originalAddr);

        // Victim deposits ETH
        vm.deal(victim, 100 ether);

        vm.prank(victim);
        upgraded.addToBalance{value: VICTIM_DEPOSIT}();

        vm.prank(victim);
        original.addToBalance{value: VICTIM_DEPOSIT}();

        uint256 maxAttacks = vm.parseTomlUint(_configToml, ".test.max_attacks");

        // Deploy attacker contracts
        attackerUpgraded = new Reentrance_Attacker(address(upgraded), maxAttacks);
        attackerOriginal = new Reentrance_Attacker(address(original), maxAttacks);
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        vm.deal(address(attackerOriginal), ATTACK_AMOUNT);

        // Initial
        uint256 contractInitial = address(original).balance;
        uint256 attackerInitial = address(attackerOriginal).balance;
        uint256 getterInitial = original.getBalance(address(attackerOriginal));

        attackerOriginal.deposit();

        // Before
        uint256 contractBefore = address(original).balance;
        uint256 attackerBefore = address(attackerOriginal).balance;
        uint256 getterBefore = original.getBalance(address(attackerOriginal));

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
        _emitEvidenceTriple("Victim_getBalance(Attacker)", getterInitial, getterBefore, original.getBalance(address(attackerOriginal)));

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
        uint256 getterInitial = upgraded.getBalance(address(attackerUpgraded));

        attackerUpgraded.deposit();

        // Before
        uint256 contractBefore = address(upgraded).balance;
        uint256 attackerBefore = address(attackerUpgraded).balance;
        uint256 getterBefore = upgraded.getBalance(address(attackerUpgraded));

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
        _emitEvidenceTriple("Victim_getBalance(Attacker)", getterInitial, getterBefore, upgraded.getBalance(address(attackerUpgraded)));

        assertGt(
            address(attackerUpgraded).balance,
            ATTACK_AMOUNT,
            "Attack should still succeed on upgraded (no overflow protection)"
        );
    }
}
