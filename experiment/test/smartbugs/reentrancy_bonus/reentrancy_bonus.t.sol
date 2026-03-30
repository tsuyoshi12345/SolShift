// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/reentrancy_bonus/reentrancy_bonus.upgraded.sol";
import "../../../src/smartbugs/reentrancy_bonus/Reentrancy_bonus_Attacker.sol";

contract Test_reentrancy_bonus is SnapshotHelper {
    Reentrancy_bonus public upgraded;
    IReentrancy_bonus public original;
    Reentrancy_bonus_Attacker public attackerUpgraded;
    Reentrancy_bonus_Attacker public attackerOriginal;

    address victim = makeAddr("victim");

    string private _configToml = vm.readFile("src/smartbugs/reentrancy_bonus/config.toml");
    uint256 VICTIM_DEPOSIT;

    function setUp() public {
        // Load test parameters from config.toml
        VICTIM_DEPOSIT = vm.parseTomlUint(_configToml, ".test.victim_deposit_finney") * 1e15;

        // Deploy upgraded (0.8.x) version
        upgraded = new Reentrancy_bonus();

        // Deploy original (0.4.x) version via artifact
        address originalAddr = deployCode("src/smartbugs/reentrancy_bonus/reentrancy_bonus.original.sol:Reentrancy_bonus");
        original = IReentrancy_bonus(originalAddr);

        // Fund contracts directly (bonus pattern has no standard deposit)
        vm.deal(address(upgraded), VICTIM_DEPOSIT);
        vm.deal(address(original), VICTIM_DEPOSIT);

        uint256 maxAttacks = vm.parseTomlUint(_configToml, ".test.max_attacks");

        // Deploy attacker contracts
        attackerUpgraded = new Reentrancy_bonus_Attacker(address(upgraded), maxAttacks);
        attackerOriginal = new Reentrancy_bonus_Attacker(address(original), maxAttacks);
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        // Initial 
        uint256 attackerInitial = address(attackerOriginal).balance;

        attackerOriginal.attack();

        // results
        _emitEvidenceTriple(
            "Attacker_balance",
            attackerInitial,
            attackerInitial,
            address(attackerOriginal).balance
        );

        assertGt(
            address(attackerOriginal).balance,
            0,
            "Attacker should have received token via bonus exploit"
        );
    }

    /// @notice 0.8.x 
    function test_AttackAlsoSucceeds_OnUpgraded() public {
        // Initial 
        uint256 attackerInitial = address(attackerUpgraded).balance;

        attackerUpgraded.attack();

        _emitEvidenceTriple(
            "Attacker_balance",
            attackerInitial,
            attackerInitial,
            address(attackerUpgraded).balance
        );

        assertGt(
            address(attackerUpgraded).balance,
            0,
            "Attack should still succeed on upgraded (no overflow protection)"
        );
    }
}
