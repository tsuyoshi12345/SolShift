/**
 * v0.4 → v0.5 upgraders
 * 
 * Handles breaking changes from Solidity 0.4.x to 0.5.x
 * 
 * Folder structure:
 * - explicit-requirements/: explicit requirements (visibility, data location, etc.)
 * - deprecated/: deprecated features
 *   - constructor/: constructor-related changes
 *   - functions/: function-related changes (callcode, suicide, sha3, throw)
 *   - conversion/: literal conversion-related changes
 *   - literals/: literals and suffixes
 *   - variables/: variable-related changes
 *   - syntax/: syntax-related changes
 * - changelog/: changelog changes (emit keyword, etc.)
 * - semantic/: semantic changes (behavior changes)
 */

// =============================================================================
// Explicit Requirements
// =============================================================================
export { 
    ExplicitVisibilityUpgrader,
    DataLocationUpgrader,
    ContractAddressMemberUpgrader,
    ContractTypeConversionUpgrader,
    AddressPayableUpgrader,
    PayableFallbackCastUpgrader,
    BytesUintConversionUpgrader,
    MsgValuePayableUpgrader
} from './explicit-requirements';

// =============================================================================
// Deprecated Features
// =============================================================================

// Constructor-related changes
export { 
    ConstructorUpgrader, 
    SolidityVersionUpgrader,
    BaseConstructorUpgrader 
} from './deprecated/constructor';

// Function-related changes
export { 
    CallcodeToDelegatecallUpgrader,
    SuicideToSelfdestructUpgrader,
    Sha3ToKeccakUpgrader,
    ThrowToAssertUpgrader,
    BlockBlockhashUpgrader
} from './deprecated/functions';

// Conversion-related changes
export { LiteralToBytesUpgrader, AddressLiteralZeroUpgrader } from './deprecated/conversion';

// Literals and suffixes
export { 
    HexPrefixUpgrader,
    HexLiteralUnitUpgrader,
    TrailingDotUpgrader,
    YearsUnitUpgrader
} from './deprecated/literals';

// Variable-related changes
export { 
    EmptyStructUpgrader,
    VarToExplicitTypeUpgrader,
    TupleAssignmentUpgrader,
    countReturnValues,
    extractTupleTypes,
    NonCompileTimeConstantUpgrader,
    isCompileTimeConstant,
    UninitializedStorageUpgrader,
    canBeInMemory,
    isLocalVariable,
    isInsideFunction,
    EmptyComponentUpgrader,
    getDefaultValueForType,
    extractTupleElementTypes,
    RecursiveStructUpgrader,
    ZeroLengthArrayUpgrader
} from './deprecated/variables';

// Syntax-related changes
export { 
    ConstantToViewUpgrader,
    ArithmeticToBoolUpgrader,
    UnaryPlusUpgrader,
    AbiEncodeLiteralUpgrader,
    EmptyReturnUpgrader,
    ModifierOnAbstractUpgrader,
    NamedFunctionTypeUpgrader,
    SingleStatementVarDeclUpgrader,
    ReservedKeywordUpgrader
} from './deprecated/syntax';

// =============================================================================
// Changelog Changes
// =============================================================================
export { EmitEventUpgrader, IdentifierAlreadyDeclaredUpgrader, AddressChecksumUpgrader } from './changelog';

// =============================================================================
// Semantic Changes
// =============================================================================
export { 
    SignedShiftToDivisionUpgrader,
    DoWhileContinueUpgrader,
    CallPaddingUpgrader,
    CallToStaticcallUpgrader,
    // AbiEncoderPaddingUpgrader, // merged into single-bytes-argument.ts
    CallGasToOptionsUpgrader
} from './semantic';

// =============================================================================
// Semantic and Syntax Changes
// =============================================================================
export { 
    SingleBytesArgumentUpgrader,
    C99ScopeRulesUpgrader,
    LowLevelCallTupleUpgrader,
} from './semantic-and-syntax';
