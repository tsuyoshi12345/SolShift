/**
 * Silent semantic changes from v0.7 to v0.8.
 * 
 * Semantic changes introduced in Solidity 0.8.0 that may not produce compiler warnings.
 * 
 * Main changes:
 * - built-in overflow/underflow checks for arithmetic operations
 *   - 0.7.x: overflow wrapped around without warnings
 *   - 0.8.x: overflow reverts unless avoided with unchecked blocks
 * - changed constraints on the right-hand side of exponentiation
 *   - 0.7.x: signed types were also allowed
 *   - 0.8.x: only unsigned types are allowed
 */

export {
    SafeMathRemovalUpgrader,
    isSafeMathCall,
    getSafeMathOperator,
    isSafeMathImport,
    isSafeMathUsing,
    isArithmeticOperator,
    hasSafeMathImport,
    analyzeSafeMathUsage,
    SafeMathAnalysis,
    SafeMathRemovalResult
} from './safe-math-removal';

export {
    ExponentiationAssociativityUpgrader,
    isExponentiationOperator,
    isExponentiationOperation,
    detectChainedExponentiation,
    findAllChainedExponentiations,
    transformExponentiationInSource,
    ChainedExponentiation
} from './exponentiation-associativity';

export {
    AssertPanicUpgrader,
    isAssertCall,
    isDivisionOrModulo,
    isIntegerDivision,
    isDenominatorZeroLiteral,
    isDenominatorNonZeroConstant,
    findAllAssertCalls,
    findAllDivisions,
    generateAssertReplacement,
    generateZeroDivisionCheck,
    analyzeAssertAndPanic,
    transformAssertInSource,
    transformDivisionInSource,
    AssertCallInfo,
    DivisionInfo,
    AssertPanicAnalysis
} from './assert-and-panic';

export {
    BytesEncodingCheckUpgrader,
    isBytesOrStringType,
    isStorageLocation,
    isBytesStorageAccess,
    findAllBytesStorageAccesses,
    generateEncodingCheck,
    generateInlineEncodingCheck,
    analyzeBytesEncoding,
    transformBytesEncodingInSource,
    BytesStorageAccessInfo,
    BytesEncodingAnalysis,
    PANIC_0x22_DESCRIPTION
} from './bytes-encoding-check';

export {
    ConstantPrecisionUpgrader,
    isConstantVariable,
    isConstantReference,
    isLiteralOnlyExpression,
    isArrayLengthExpression,
    resolveConstantValue,
    resolveExpression,
    evaluateConstantExpression,
    findAllConstantReferences,
    findConstantReferencesInArrayLength,
    analyzeConstantPrecision,
    generateConstantInlineCode,
    transformConstantPrecisionInSource,
    ConstantReferenceInfo,
    ResolvedConstant,
    ConstantPrecisionAnalysis,
    PRECISION_AFFECTED_PATTERNS,
    CONSTANT_PRECISION_DESCRIPTION
} from './constant-precision';

export {
    ByteToBytes1Upgrader,
    isByteType,
    findAllByteTypes,
    analyzeByteTypes,
    generateBytes1Replacement,
    transformByteToBytes1InSource,
    ByteTypeInfo,
    ByteTypeAnalysis,
    BYTE_TYPE_REMOVAL_DESCRIPTION
} from './byte-to-bytes1';
