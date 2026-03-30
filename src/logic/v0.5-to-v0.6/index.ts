/**
 * v0.5 → v0.6 upgraders
 * 
 * Handles breaking changes when migrating from Solidity 0.5.x to 0.6.x.
 * 
 * Folder structure:
 * - explicit-requirements/   : changes that require explicit source updates
 * - semantic-and-syntax/     : semantic and syntax changes
 * - no-warning-change/       : changes the compiler may not warn about
 * 
 * The following categories do not need upgraders because they do not change
 * existing Solidity programs:
 * - new-features             : new features (try/catch, new modifier syntax, etc.)
 *                              do not require rewriting existing code
 * - interface-changes        : interface changes with no AST-level transformation
 * - new-error-reporter       : compiler-internal error reporting feature
 * - metadata-hash-options    : compiler metadata hash options
 * - yul-optimizer            : compiler Yul optimizer option
 * - c-api-changes            : C API changes for external tooling, not source migration
 */

// explicit-requirements (changes requiring explicit updates)
export { VirtualOverrideUpgrader } from './explicit-requirements/virtual-override';
export { ArrayLengthAssignmentUpgrader } from './explicit-requirements/array-length-assignment';
export { AbstractContractUpgrader } from './explicit-requirements/abstract-contract';
export { LibraryFunctionsUpgrader } from './explicit-requirements/library-functions';
export { AssemblyVariableNamesUpgrader } from './explicit-requirements/assembly-variable-names';
export { AssemblyShadowingUpgrader } from './explicit-requirements/assembly-shadowing';
export { AssemblyBuiltinFunctionsUpgrader } from './explicit-requirements/assembly-builtin-functions';
export { StateVariableShadowingUpgrader } from './explicit-requirements/state-variable-shadowing';

// semantic-and-syntax (semantic and syntax changes)
export { FallbackUpgrader } from './semantic-and-syntax/fallback';
export { ExternalFunctionAddressUpgrader } from './semantic-and-syntax/external-function-address';
export { ArrayPushReturnUpgrader } from './semantic-and-syntax/array-push-return';

// no-warning-change (changes the compiler may not warn about)
export { ExponentiationBaseTypeUpgrader } from './no-warning-change/exp-base-type-upgrade';

// new-features (features newly required in Solidity 0.6)
export { NatSpecReturnParamUpgrader } from './new-features/natspec-return-param';
