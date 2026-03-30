// SPDX-License-Identifier: MIT
// MANUAL_IMPLEMENTATION
pragma solidity ^0.8.20;

// 0x941d_eth_fund — CashOut() reentrancy with block.number check
// CashOut sends ETH via call BEFORE decrementing balances (CEI violation).
// Extra constraint: block.number > lastBlock — need vm.roll(+1) between deposit and CashOut.
// 2-step attack: deposit() → vm.roll → triggerAttack()
// 0.8.x: balances -= _am causes underflow on reentrancy → revert → attack fails.

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/0x941d225236464a25eb18076df7da6a91d0f95e9e/0x941d225236464a25eb18076df7da6a91d0f95e9e.upgraded.sol";
import "../../../src/smartbugs/0x941d225236464a25eb18076df7da6a91d0f95e9e/ETH_FUND_Attacker.sol";

contract Test_0x941d_eth_fund is SnapshotHelper {
    ETH_FUND public upgraded;
    IETH_FUND public original;
    ETH_FUND_Attacker public attackerUpgraded;
    ETH_FUND_Attacker public attackerOriginal;

    address victim = makeAddr("victim");

    string private _configToml = vm.readFile("src/smartbugs/0x941d225236464a25eb18076df7da6a91d0f95e9e/config.toml");
    uint256 VICTIM_DEPOSIT;
    uint256 ATTACK_AMOUNT;

    function setUp() public {
        VICTIM_DEPOSIT = vm.parseTomlUint(_configToml, ".test.victim_deposit_finney") * 1e15;
        ATTACK_AMOUNT = vm.parseTomlUint(_configToml, ".test.attack_amount_finney") * 1e15;

        // Deploy helper contracts
        Log helperUpgraded = new Log();
        address helperOrigAddr = deployCode("src/smartbugs/0x941d225236464a25eb18076df7da6a91d0f95e9e/0x941d225236464a25eb18076df7da6a91d0f95e9e.original.sol:Log");

        // Deploy upgraded (0.8.x) version
        upgraded = new ETH_FUND(address(helperUpgraded));

        // Deploy original (0.4.x) version via artifact
        address originalAddr = deployCode("src/smartbugs/0x941d225236464a25eb18076df7da6a91d0f95e9e/0x941d225236464a25eb18076df7da6a91d0f95e9e.original.sol:ETH_FUND", abi.encode(helperOrigAddr));
        original = IETH_FUND(originalAddr);

        // Victim deposits ETH
        vm.deal(victim, 100 ether);
        vm.prank(victim);
        upgraded.Deposit{value: VICTIM_DEPOSIT}();
        vm.prank(victim);
        original.Deposit{value: VICTIM_DEPOSIT}();

        uint256 maxAttacks = vm.parseTomlUint(_configToml, ".test.max_attacks");

        // Deploy attacker contracts
        attackerUpgraded = new ETH_FUND_Attacker(address(upgraded), maxAttacks);
        attackerOriginal = new ETH_FUND_Attacker(address(original), maxAttacks);
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        vm.deal(address(attackerOriginal), ATTACK_AMOUNT);

        // Initial
        uint256 contractInitial = address(original).balance;
        uint256 attackerInitial = address(attackerOriginal).balance;
        uint256 getterInitial = original.balances(address(attackerOriginal));

        attackerOriginal.deposit();

        vm.roll(block.number + 1);

        // Before
        uint256 contractBefore = address(original).balance;
        uint256 attackerBefore = address(attackerOriginal).balance;
        uint256 getterBefore = original.balances(address(attackerOriginal));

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
