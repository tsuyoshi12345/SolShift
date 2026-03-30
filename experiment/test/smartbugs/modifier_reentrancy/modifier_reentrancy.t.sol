// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../helpers/SnapshotHelper.sol";
import "../../../src/smartbugs/modifier_reentrancy/modifier_reentrancy.upgraded.sol";
import "../../../src/smartbugs/modifier_reentrancy/ModifierEntrancy_Attacker.sol";

contract Test_modifier_reentrancy is SnapshotHelper {
    ModifierEntrancy public upgraded;
    IModifierEntrancy public original;
    ModifierEntrancy_Attacker public attackerUpgraded;
    ModifierEntrancy_Attacker public attackerOriginal;

    string private _configToml = vm.readFile("src/smartbugs/modifier_reentrancy/config.toml");

    function setUp() public {
        // Deploy upgraded (0.8.x) version
        upgraded = new ModifierEntrancy();

        // Deploy original (0.4.x) version via artifact
        address originalAddr = deployCode("src/smartbugs/modifier_reentrancy/modifier_reentrancy.original.sol:ModifierEntrancy");
        original = IModifierEntrancy(originalAddr);

        // Deploy attacker contracts
        attackerUpgraded = new ModifierEntrancy_Attacker(address(upgraded));
        attackerOriginal = new ModifierEntrancy_Attacker(address(original));
    }

    /// @notice 0.4.x
    function test_AttackSucceeds_OnOriginal() public {
        // Initial
        uint256 getterInitial = original.tokenBalance(address(attackerOriginal));

        attackerOriginal.attack();

        // results
        _emitEvidenceTriple(
            "Victim_tokenBalance[Attacker]",
            getterInitial,
            getterInitial,
            original.tokenBalance(address(attackerOriginal))
        );

        assertGt(
            original.tokenBalance(address(attackerOriginal)),
            20,
            "Attacker should get more than 20 tokens via modifier reentrancy"
        );
    }

    /// @notice 0.8.x 
    function test_AttackFails_OnUpgraded() public {
        // Initial
        uint256 getterInitial = upgraded.tokenBalance(address(attackerUpgraded));

        try attackerUpgraded.attack() {
            // If didn't revert, verify attacker got at most 20 tokens (no re-entry)
            assertLe(
                upgraded.tokenBalance(address(attackerUpgraded)),
                20,
                "Attacker should not profit via modifier reentrancy on 0.8.x"
            );
        } catch {
            // Expected: STATICCALL restriction prevents re-entry
        }

        // results
        _emitEvidenceTriple(
            "Victim_tokenBalance[Attacker]",
            getterInitial,
            getterInitial,
            upgraded.tokenBalance(address(attackerUpgraded))
        );
    }
}
