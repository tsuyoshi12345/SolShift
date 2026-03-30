/**
 * v0.6 → v0.7 Upgrader
 * 
 * Handles breaking changes from Solidity 0.6.x to 0.7.x.
 * 
 * Folder structure:
 * - silent-semantic-changes/       : silent semantic changes
 * - syntax-changes/                : syntax changes
 * - inline-assembly/               : inline assembly changes
 * - removal-of-unused-unsafe/      : removal of unused or unsafe features
 *   - mappings-outside-storage/    : mappings outside storage
 *   - functions-and-events/        : functions and events
 *   - expressions/                 : expressions
 *   - declarations/                : declarations
 * - interface-changes/             : interface changes (no AST-level changes)
 * 
 * Main changes (https://docs.soliditylang.org/en/v0.7.0/070-breaking-changes.html):
 * 
 * 1. Silent semantic changes:
 *    - Type inference changes for exponentiation and shift operations that mix literals and non-literals
 * 
 * 2. Syntax changes:
 *    - gas/value syntax for external calls: x.f.gas(10000).value(1 ether)() → x.f{gas: 10000, value: 2 ether}()
 *    - `now` deprecated → `block.timestamp` recommended
 *    - NatSpec comment restrictions (public state variables only)
 *    - `gwei` becomes a reserved keyword
 *    - String literal restrictions (printable ASCII + escape sequences)
 *    - Unicode string literals introduced (`unicode"..."`)
 *    - State mutability inheritance restrictions
 * 
 * 3. Inline assembly:
 *    - User-defined function and variable names can no longer use `.`
 *    - Storage pointer access changes from _slot/_offset → .slot/.offset
 * 
 * 4. Removal of unused or unsafe features:
 *    - mappings outside storage: structs/arrays containing mappings are storage-only
 *    - functions and events: constructor visibility no longer needed, virtual library functions banned,
 *      duplicate events banned, and `using A for B` inheritance restricted
 *    - expressions: signed shifts banned, finney/szabo units removed
 *    - declarations: `var` becomes a parser error
 * 
 * 5. Interface changes:
 *    - JSON AST marking for hex string literals
 *    - Removal of null members from the JSON AST
 *    - Unified NatSpec output format
 */

// silent-semantic-changes (silent semantic changes)
export { ExponentiationShiftTypeUpgrader } from './silent-semantic-changes/exponentiation-shift-type';

// syntax-changes (syntax changes)
export { GasValueSyntaxUpgrader } from './syntax-changes/gas-value-syntax';
export { NowDeprecationUpgrader } from './syntax-changes/now-deprecation';
export { NatSpecCommentUpgrader, convertNatSpecComments } from './syntax-changes/natspec-comment';
// export { GweiKeywordUpgrader } from './syntax-changes/gwei-keyword';
// export { StringLiteralUpgrader } from './syntax-changes/string-literal';
// export { StateMutabilityInheritanceUpgrader } from './syntax-changes/state-mutability-inheritance';

// inline-assembly (inline assembly changes)
// export { AssemblyDotNotationUpgrader } from './inline-assembly/assembly-dot-notation';
// export { StorageSlotOffsetUpgrader } from './inline-assembly/storage-slot-offset';
export { AssemblyFunctionScopeUpgrader } from './inline-assembly/assembly-function-scope';

// removal-of-unused-unsafe (removal of unused or unsafe features)
// mappings-outside-storage
// export { MappingsOutsideStorageUpgrader } from './removal-of-unused-unsafe/mappings-outside-storage/mappings-outside-storage';

// functions-and-events
// export { ConstructorVisibilityUpgrader } from './removal-of-unused-unsafe/functions-and-events/constructor-visibility';
// export { LibraryVirtualUpgrader } from './removal-of-unused-unsafe/functions-and-events/library-virtual';
// export { DuplicateEventsUpgrader } from './removal-of-unused-unsafe/functions-and-events/duplicate-events';
// export { UsingForInheritanceUpgrader } from './removal-of-unused-unsafe/functions-and-events/using-for-inheritance';

// expressions
// export { SignedShiftUpgrader } from './removal-of-unused-unsafe/expressions/signed-shift';
// export { FinneySzaboUpgrader } from './removal-of-unused-unsafe/expressions/finney-szabo';

// declarations
// export { VarKeywordUpgrader } from './removal-of-unused-unsafe/declarations/var-keyword';

// interface-changes (interface changes - no AST-level changes)
// This category only changes compiler output format, so no upgrader is needed.

// non-breaking-enhancements (non-breaking enhancements - disabled by default, enable with --upgraders)
export { ImmutableUpgrader, isCompileTimeConstant, shouldBeImmutable } from './non-breaking-enhancements/immutable';
