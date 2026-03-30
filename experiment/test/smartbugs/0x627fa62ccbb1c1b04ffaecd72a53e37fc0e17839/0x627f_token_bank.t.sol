// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/0x627fa62ccbb1c1b04ffaecd72a53e37fc0e17839/0x627fa62ccbb1c1b04ffaecd72a53e37fc0e17839.upgraded.sol";
import "../../../src/smartbugs/0x627fa62ccbb1c1b04ffaecd72a53e37fc0e17839/TokenBank_Attacker.sol";

contract Test_0x627f_token_bank is SnapshotHelper {
    TokenBank public upgraded;
    ITokenBank public original;
    TokenBank_Attacker public attackerUpgraded;
    TokenBank_Attacker public attackerOriginal;

    address victim = makeAddr("victim");

    string private _configToml = vm.readFile("src/smartbugs/0x627fa62ccbb1c1b04ffaecd72a53e37fc0e17839/config.toml");
    uint256 VICTIM_DEPOSIT;
    uint256 ATTACK_AMOUNT;

    function setUp() public {
        // Load test parameters from config.toml
        VICTIM_DEPOSIT = vm.parseTomlUint(_configToml, ".test.victim_deposit_finney") * 1e15;
        ATTACK_AMOUNT = vm.parseTomlUint(_configToml, ".test.attack_amount_finney") * 1e15;

        // Deploy upgraded (0.8.x) version
        upgraded = new TokenBank();

        // Deploy original (0.4.x) version via artifact
        address originalAddr = deployCode("src/smartbugs/0x627fa62ccbb1c1b04ffaecd72a53e37fc0e17839/0x627fa62ccbb1c1b04ffaecd72a53e37fc0e17839.original.sol:TokenBank");
        original = ITokenBank(originalAddr);

        uint256 maxAttacks = vm.parseTomlUint(_configToml, ".test.max_attacks");

        // Deploy attacker contracts (before ownership setup)
        attackerUpgraded = new TokenBank_Attacker(address(upgraded), maxAttacks);
        attackerOriginal = new TokenBank_Attacker(address(original), maxAttacks);

        // Set Ownable.owner (slot 1) to attacker address via vm.store
        // NOTE: In 0.4.x, Token redeclares 'address owner' which creates
        //   a SEPARATE storage slot (slot 2) shadowing Ownable.owner (slot 1).
        //   initTokenBank() sets Token.owner (slot 2), NOT Ownable.owner.
        //   The onlyOwner modifier checks Ownable.owner (slot 1).
        //   Also: initTokenBank() sets MinDeposit = 1 ether, making Deposit()
        //   reject deposits of exactly 1 ether (uses > not >=).
        //   By using vm.store directly, MinDeposit stays 0 and any deposit works.
        vm.store(address(original), bytes32(uint256(1)), bytes32(uint256(uint160(address(attackerOriginal)))));
        vm.store(address(upgraded), bytes32(uint256(1)), bytes32(uint256(uint160(address(attackerUpgraded)))));

        // Victim deposits ETH (MinDeposit = 0, any amount > 0 accepted)
        vm.deal(victim, 100 ether);

        vm.prank(victim);
        upgraded.Deposit{value: VICTIM_DEPOSIT}();

        vm.prank(victim);
        original.Deposit{value: VICTIM_DEPOSIT}();
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        vm.deal(address(attackerOriginal), ATTACK_AMOUNT);

        // Initial
        uint256 contractInitial = address(original).balance;
        uint256 attackerInitial = address(attackerOriginal).balance;
        uint256 getterInitial = original.Holders(address(attackerOriginal));

        attackerOriginal.deposit();

        // Before
        uint256 contractBefore = address(original).balance;
        uint256 attackerBefore = address(attackerOriginal).balance;
        uint256 getterBefore = original.Holders(address(attackerOriginal));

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
        _emitEvidenceTriple("Victim_Holders[Attacker]", getterInitial, getterBefore, original.Holders(address(attackerOriginal)));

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
        uint256 getterInitial = upgraded.Holders(address(attackerUpgraded));

        attackerUpgraded.deposit();

        // Before 
        uint256 contractBefore = address(upgraded).balance;
        uint256 attackerBefore = address(attackerUpgraded).balance;
        uint256 getterBefore = upgraded.Holders(address(attackerUpgraded));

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
        _emitEvidenceTriple("Victim_Holders[Attacker]", getterInitial, getterBefore, upgraded.Holders(address(attackerUpgraded)));

    }
}
