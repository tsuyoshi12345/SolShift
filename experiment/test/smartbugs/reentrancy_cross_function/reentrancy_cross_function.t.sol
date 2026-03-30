// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/reentrancy_cross_function/reentrancy_cross_function.upgraded.sol";
import "../../../src/smartbugs/reentrancy_cross_function/Reentrancy_cross_function_Attacker.sol";
import "../../../src/smartbugs/reentrancy_cross_function/Reentrancy_cross_function_Accomplice.sol";

contract Test_reentrancy_cross_function is SnapshotHelper {
    Reentrancy_cross_function public upgraded;
    IReentrancy_cross_function public original;
    Reentrancy_cross_function_Attacker public attackerUpgraded;
    Reentrancy_cross_function_Attacker public attackerOriginal;
    Reentrancy_cross_function_Accomplice public accompliceUpgraded;
    Reentrancy_cross_function_Accomplice public accompliceOriginal;

    address victim = makeAddr("victim");

    string private _configToml = vm.readFile("src/smartbugs/reentrancy_cross_function/config.toml");
    uint256 VICTIM_DEPOSIT;
    uint256 ATTACK_AMOUNT;

    function setUp() public {
        VICTIM_DEPOSIT = vm.parseTomlUint(_configToml, ".test.victim_deposit_finney") * 1e15;
        ATTACK_AMOUNT = vm.parseTomlUint(_configToml, ".test.attack_amount_finney") * 1e15;

        upgraded = new Reentrancy_cross_function();

        address originalAddr = deployCode("src/smartbugs/reentrancy_cross_function/reentrancy_cross_function.original.sol:Reentrancy_cross_function");
        original = IReentrancy_cross_function(originalAddr);

        vm.deal(victim, 100 ether);

        vm.prank(victim);
        upgraded.deposit{value: VICTIM_DEPOSIT}();

        vm.prank(victim);
        original.deposit{value: VICTIM_DEPOSIT}();

        uint256 maxAttacks = vm.parseTomlUint(_configToml, ".test.max_attacks");

        // Deploy attacker contracts
        attackerUpgraded = new Reentrancy_cross_function_Attacker(address(upgraded), maxAttacks);
        attackerOriginal = new Reentrancy_cross_function_Attacker(address(original), maxAttacks);

        // Deploy accomplice contracts (target + attacker address)
        accompliceUpgraded = new Reentrancy_cross_function_Accomplice(
            address(upgraded), payable(address(attackerUpgraded))
        );
        accompliceOriginal = new Reentrancy_cross_function_Accomplice(
            address(original), payable(address(attackerOriginal))
        );

        // Link attacker ↔ accomplice
        attackerUpgraded.setAccomplice(address(accompliceUpgraded));
        attackerOriginal.setAccomplice(address(accompliceOriginal));
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        vm.deal(address(attackerOriginal), ATTACK_AMOUNT);

        uint256 contractInitial = address(original).balance;
        uint256 attackerInitial = address(attackerOriginal).balance;

        attackerOriginal.deposit();

        uint256 contractBefore = address(original).balance;
        uint256 attackerBefore = address(attackerOriginal).balance;

        attackerOriginal.triggerAttack();

        _emitEvidenceTriple("Victim_balance", contractInitial, contractBefore, address(original).balance);
        _emitEvidenceTriple("Attacker_balance", attackerInitial, attackerBefore, address(attackerOriginal).balance);

        assertGt(address(attackerOriginal).balance, ATTACK_AMOUNT, "Attacker should profit");
        assertLt(address(original).balance, contractInitial, "Victim should lose ETH");
    }

    /// @notice 0.8.x
    function test_AttackAlsoSucceeds_OnUpgraded() public {
        vm.deal(address(attackerUpgraded), ATTACK_AMOUNT);

        uint256 contractInitial = address(upgraded).balance;
        uint256 attackerInitial = address(attackerUpgraded).balance;

        attackerUpgraded.deposit();

        uint256 contractBefore = address(upgraded).balance;
        uint256 attackerBefore = address(attackerUpgraded).balance;

        attackerUpgraded.triggerAttack();

        _emitEvidenceTriple("Victim_balance", contractInitial, contractBefore, address(upgraded).balance);
        _emitEvidenceTriple("Attacker_balance", attackerInitial, attackerBefore, address(attackerUpgraded).balance);

        assertGt(address(attackerUpgraded).balance, ATTACK_AMOUNT, "Attacker should profit on upgraded too");
        assertLt(address(upgraded).balance, contractInitial, "Victim should lose ETH");
    }
}
