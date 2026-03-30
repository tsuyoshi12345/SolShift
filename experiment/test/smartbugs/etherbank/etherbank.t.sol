// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/etherbank/etherbank.upgraded.sol";
import "../../../src/smartbugs/etherbank/EtherBank_Attacker.sol";

contract Test_etherbank is SnapshotHelper {
    EtherBank public upgraded;
    IEtherBank public original;
    EtherBank_Attacker public attackerUpgraded;
    EtherBank_Attacker public attackerOriginal;

    address victim = makeAddr("victim");

    string private _configToml = vm.readFile("src/smartbugs/etherbank/config.toml");
    uint256 VICTIM_DEPOSIT;
    uint256 ATTACK_AMOUNT;

    function setUp() public {
        VICTIM_DEPOSIT = vm.parseTomlUint(_configToml, ".test.victim_deposit_finney") * 1e15;
        ATTACK_AMOUNT = vm.parseTomlUint(_configToml, ".test.attack_amount_finney") * 1e15;

        // Deploy upgraded (0.8.x) version
        upgraded = new EtherBank();

        // Deploy original (0.4.x) version via artifact
        address originalAddr = deployCode("src/smartbugs/etherbank/etherbank.original.sol:EtherBank");
        original = IEtherBank(originalAddr);

        // Victim deposits ETH
        vm.deal(victim, 100 ether);

        // Upgraded: call addToBalance directly (has payable)
        vm.prank(victim);
        upgraded.addToBalance{value: VICTIM_DEPOSIT}();

        // Original: addToBalance() lacks payable in 0.4.x → use vm.store + vm.deal
        // userBalances is mapping(address => uint) at slot 0
        bytes32 victimBalanceSlot = keccak256(abi.encode(victim, uint256(0)));
        vm.store(address(original), victimBalanceSlot, bytes32(VICTIM_DEPOSIT));
        vm.deal(address(original), VICTIM_DEPOSIT);

        uint256 maxAttacks = vm.parseTomlUint(_configToml, ".test.max_attacks");

        // Deploy attacker contracts
        attackerUpgraded = new EtherBank_Attacker(address(upgraded), maxAttacks);
        attackerOriginal = new EtherBank_Attacker(address(original), maxAttacks);
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        // Initial
        uint256 contractInitial = address(original).balance;
        uint256 attackerInitial = address(attackerOriginal).balance;
        uint256 getterInitial = original.getBalance(address(attackerOriginal));

        bytes32 attackerBalanceSlot = keccak256(abi.encode(address(attackerOriginal), uint256(0)));
        vm.store(address(original), attackerBalanceSlot, bytes32(ATTACK_AMOUNT));
        vm.deal(address(original), address(original).balance + ATTACK_AMOUNT);

        // Before
        uint256 contractBefore = address(original).balance;
        uint256 attackerBefore = address(attackerOriginal).balance;
        uint256 getterBefore = original.getBalance(address(attackerOriginal));

        attackerOriginal.triggerAttack(ATTACK_AMOUNT);

        // results
        _emitEvidenceTriple("Victim_balance", contractInitial, contractBefore, address(original).balance);
        _emitEvidenceTriple("Attacker_balance", attackerInitial, attackerBefore, address(attackerOriginal).balance);
        _emitEvidenceTriple("Victim_getBalance[Attacker]", getterInitial, getterBefore, original.getBalance(address(attackerOriginal)));

        assertGt(
            address(attackerOriginal).balance,
            0,
            "Attack should steal ETH"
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
        _emitEvidenceTriple("Victim_balance", contractInitial, contractBefore, address(upgraded).balance);
        _emitEvidenceTriple("Attacker_balance", attackerInitial, attackerBefore, address(attackerUpgraded).balance);
        _emitEvidenceTriple("Victim_getBalance[Attacker]", getterInitial, getterBefore, upgraded.getBalance(address(attackerUpgraded)));

        assertGt(
            address(attackerUpgraded).balance,
            0,
            "Attack should steal ETH on upgraded (no overflow protection)"
        );
        assertLt(
            address(upgraded).balance,
            contractBefore,
            "Upgraded contract should lose ETH"
        );
    }
}
