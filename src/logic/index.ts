/**
 * Entry point for the logic module
 * Exports all upgraders and related types
 */

// Base classes and types
export { BaseASTUpgrader, PostprocessorList } from './base';

// v0.4 → v0.5 upgraders (re-exported from the new folder structure)
export {
    // Explicit requirements
    ExplicitVisibilityUpgrader,
    DataLocationUpgrader,
    ContractAddressMemberUpgrader,
    ContractTypeConversionUpgrader,
    AddressPayableUpgrader,
    PayableFallbackCastUpgrader,
    BytesUintConversionUpgrader,
    MsgValuePayableUpgrader,
    EmitEventUpgrader,
    IdentifierAlreadyDeclaredUpgrader,
    // Constructors
    ConstructorUpgrader,
    SolidityVersionUpgrader,
    BaseConstructorUpgrader,
    // Functions
    CallcodeToDelegatecallUpgrader,
    SuicideToSelfdestructUpgrader,
    Sha3ToKeccakUpgrader,
    ThrowToAssertUpgrader,
    BlockBlockhashUpgrader,
    // Conversions
    LiteralToBytesUpgrader,
    // Literals and suffixes
    HexPrefixUpgrader,
    HexLiteralUnitUpgrader,
    TrailingDotUpgrader,
    YearsUnitUpgrader,
    // Variables
    EmptyStructUpgrader,
    VarToExplicitTypeUpgrader,
    TupleAssignmentUpgrader,
    NonCompileTimeConstantUpgrader,
    UninitializedStorageUpgrader,
    EmptyComponentUpgrader,
    RecursiveStructUpgrader,
    ZeroLengthArrayUpgrader,
    // Syntax
    ConstantToViewUpgrader,
    ArithmeticToBoolUpgrader,
    UnaryPlusUpgrader,
    AbiEncodeLiteralUpgrader,
    EmptyReturnUpgrader,
    ModifierOnAbstractUpgrader,
    NamedFunctionTypeUpgrader,
    SingleStatementVarDeclUpgrader,
    ReservedKeywordUpgrader,
    // Semantic changes
    DoWhileContinueUpgrader,
    CallPaddingUpgrader,
    CallToStaticcallUpgrader,
    // AbiEncoderPaddingUpgrader, // merged into single-bytes-argument.ts
    CallGasToOptionsUpgrader,
    // Semantic and syntax changes
    SingleBytesArgumentUpgrader,
    C99ScopeRulesUpgrader,
    LowLevelCallTupleUpgrader
} from './v0.4-to-v0.5';

// v0.5 → v0.6 upgraders
export { FallbackUpgrader } from './v0.5-to-v0.6/semantic-and-syntax/fallback';
export { VirtualOverrideUpgrader } from './v0.5-to-v0.6/explicit-requirements/virtual-override';
export { ArrayLengthAssignmentUpgrader } from './v0.5-to-v0.6/explicit-requirements/array-length-assignment';
export { AbstractContractUpgrader } from './v0.5-to-v0.6/explicit-requirements/abstract-contract';
export { LibraryFunctionsUpgrader } from './v0.5-to-v0.6/explicit-requirements/library-functions';
export { AssemblyVariableNamesUpgrader } from './v0.5-to-v0.6/explicit-requirements/assembly-variable-names';
export { AssemblyShadowingUpgrader } from './v0.5-to-v0.6/explicit-requirements/assembly-shadowing';
export { AssemblyBuiltinFunctionsUpgrader } from './v0.5-to-v0.6/explicit-requirements/assembly-builtin-functions';
export { StateVariableShadowingUpgrader } from './v0.5-to-v0.6/explicit-requirements/state-variable-shadowing';
export { ExternalFunctionAddressUpgrader } from './v0.5-to-v0.6/semantic-and-syntax/external-function-address';
export { ArrayPushReturnUpgrader } from './v0.5-to-v0.6/semantic-and-syntax/array-push-return';
export { ExponentiationBaseTypeUpgrader } from './v0.5-to-v0.6/no-warning-change/exp-base-type-upgrade';

// v0.6 → v0.7 upgraders
export { ExponentiationShiftTypeUpgrader } from './v0.6-to-v0.7/silent-semantic-changes/exponentiation-shift-type';
export { GasValueSyntaxUpgrader } from './v0.6-to-v0.7/syntax-changes/gas-value-syntax';
export { NowDeprecationUpgrader } from './v0.6-to-v0.7/syntax-changes/now-deprecation';
export { NatSpecCommentUpgrader, convertNatSpecComments } from './v0.6-to-v0.7/syntax-changes/natspec-comment';
// ImmutableUpgrader is placed in v0.6-to-v0.7 because it was introduced as a new feature in Solidity 0.6.5
export { ImmutableUpgrader, isCompileTimeConstant, shouldBeImmutable } from './v0.6-to-v0.7/non-breaking-enhancements/immutable';

// v0.7 → v0.8 upgraders
// Note: now → block.timestamp is handled by NowDeprecationUpgrader in v0.6 → v0.7
export {
    SafeMathRemovalUpgrader,
    isSafeMathCall,
    getSafeMathOperator,
    isSafeMathImport,
    isSafeMathUsing,
    isArithmeticOperator,
    hasSafeMathImport,
    analyzeSafeMathUsage
} from './v0.7-to-v0.8/silent-semantic-changes/safe-math-removal';

// Version-specific submodules (for bulk imports)
export * as v04_to_v05 from './v0.4-to-v0.5';
export * as v05_to_v06 from './v0.5-to-v0.6';
export * as v06_to_v07 from './v0.6-to-v0.7';
export * as v07_to_v08 from './v0.7-to-v0.8';

// Version configuration
export {
    SolidityMajorVersion,
    VersionTransition,
    VERSION_TRANSITIONS,
    VERSION_ORDER,
    normalizeVersion,
    compareVersions,
    getTransitionPath,
    getUpgradersForTransition,
    getUpgradersForSingleStep
} from './version-config';

// Registry
export { UpgraderRegistry } from './registry';
