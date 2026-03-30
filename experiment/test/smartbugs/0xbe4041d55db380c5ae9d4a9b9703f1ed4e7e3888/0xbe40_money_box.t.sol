// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/0xbe4041d55db380c5ae9d4a9b9703f1ed4e7e3888/0xbe4041d55db380c5ae9d4a9b9703f1ed4e7e3888.upgraded.sol";
import "../../../src/smartbugs/0xbe4041d55db380c5ae9d4a9b9703f1ed4e7e3888/MONEY_BOX_Attacker.sol";

contract Test_0xbe40_money_box is SnapshotHelper {
    MONEY_BOX public upgraded;
    IMONEY_BOX public original;
    MONEY_BOX_Attacker public attackerUpgraded;
    MONEY_BOX_Attacker public attackerOriginal;

    address victim = makeAddr("victim");

    string private _configToml = vm.readFile("src/smartbugs/0xbe4041d55db380c5ae9d4a9b9703f1ed4e7e3888/config.toml");
    uint256 VICTIM_DEPOSIT;
    uint256 ATTACK_AMOUNT;

    function setUp() public {
        // Load test parameters from config.toml
        VICTIM_DEPOSIT = vm.parseTomlUint(_configToml, ".test.victim_deposit_finney") * 1e15;
        ATTACK_AMOUNT = vm.parseTomlUint(_configToml, ".test.attack_amount_finney") * 1e15;

        // Deploy helper contracts
        Log helperUpgraded = new Log();
        address helperOrigAddr = deployCode("src/smartbugs/0xbe4041d55db380c5ae9d4a9b9703f1ed4e7e3888/0xbe4041d55db380c5ae9d4a9b9703f1ed4e7e3888.original.sol:Log");

        // Deploy upgraded (0.8.x) version
        upgraded = new MONEY_BOX();

        // Deploy original (0.4.x) version via artifact
        address originalAddr = deployCode("src/smartbugs/0xbe4041d55db380c5ae9d4a9b9703f1ed4e7e3888/0xbe4041d55db380c5ae9d4a9b9703f1ed4e7e3888.original.sol:MONEY_BOX");
        original = IMONEY_BOX(originalAddr);

        // Initialize contracts (init pattern: SetLogFile + Initialized)
        upgraded.SetLogFile(address(helperUpgraded));
        (bool ok, ) = address(original).call(abi.encodeWithSignature("SetLogFile(address)", helperOrigAddr));
        require(ok, "SetLogFile failed on original");

        // Victim deposits ETH
        vm.deal(victim, 100 ether);

        vm.prank(victim);
        upgraded.Put{value: VICTIM_DEPOSIT}(0);

        vm.prank(victim);
        original.Put{value: VICTIM_DEPOSIT}(0);

        // Skip timelock (timestamp and block number)
        vm.warp(block.timestamp + 2 weeks);
        vm.roll(block.number + 1);

        uint256 maxAttacks = vm.parseTomlUint(_configToml, ".test.max_attacks");

        // Deploy attacker contracts
        attackerUpgraded = new MONEY_BOX_Attacker(address(upgraded), maxAttacks);
        attackerOriginal = new MONEY_BOX_Attacker(address(original), maxAttacks);
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        vm.deal(address(attackerOriginal), ATTACK_AMOUNT);

        // Initial
        uint256 contractInitial = address(original).balance;
        uint256 attackerInitial = address(attackerOriginal).balance;
        uint256 getterInitial;
        (, getterInitial) = original.Acc(address(attackerOriginal));

        attackerOriginal.deposit();

        vm.warp(block.timestamp + 1);
        vm.roll(block.number + 1);

        // Before
        uint256 contractBefore = address(original).balance;
        uint256 attackerBefore = address(attackerOriginal).balance;
        uint256 getterBefore;
        (, getterBefore) = original.Acc(address(attackerOriginal));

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
        uint256 getterAfter;
        (, getterAfter) = original.Acc(address(attackerOriginal));
        _emitEvidenceTriple("Victim_Acc[Attacker].balance", getterInitial, getterBefore, getterAfter);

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
        uint256 getterInitial;
        (, getterInitial) = upgraded.Acc(address(attackerUpgraded));

        attackerUpgraded.deposit();

        vm.warp(block.timestamp + 1);
        vm.roll(block.number + 1);

        // Before
        uint256 contractBefore = address(upgraded).balance;
        uint256 attackerBefore = address(attackerUpgraded).balance;
        uint256 getterBefore;
        (, getterBefore) = upgraded.Acc(address(attackerUpgraded));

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
        uint256 getterAfter;
        (, getterAfter) = upgraded.Acc(address(attackerUpgraded));
        _emitEvidenceTriple("Victim_Acc[Attacker].balance", getterInitial, getterBefore, getterAfter);

    }
}
