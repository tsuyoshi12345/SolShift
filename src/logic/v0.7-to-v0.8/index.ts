/**
 * v0.7 → v0.8 Upgrader
 * 
 * Handles breaking changes from Solidity 0.7.x to 0.8.x
 * 
 * Folder structure:
 * - silent-semantic-changes/      : silent semantic changes
 * - new-restrictions/             : new restrictions
 * - interface-changes/            : interface changes
 * 
 * Main changes (https://docs.soliditylang.org/en/v0.8.0/080-breaking-changes.html):
 * 
 * 1. Silent semantic changes:
 *    - Built-in arithmetic overflow/underflow checks
 *    - Right-hand type restriction for exponentiation (unsigned types only)
 *    - Revert on abi.decode() failure
 * 
 * 2. New restrictions:
 *    - ABIEncoderV2 enabled by default
 *    - Stricter type conversions
 * 
 * 3. Interface changes:
 *    - Changes to the JSON AST output format
 *    - Changes to NatSpec handling
 * 
 * Note: removal of the `now` keyword is already handled by the v0.6→v0.7 NowDeprecationUpgrader
 * Note: immutable migration was moved to v0.6→v0.7 non-breaking-enhancements
 */

// silent-semantic-changes (silent semantic changes)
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
} from './silent-semantic-changes/safe-math-removal';

export {
    ExponentiationAssociativityUpgrader,
    isExponentiationOperator,
    isExponentiationOperation,
    detectChainedExponentiation,
    findAllChainedExponentiations,
    transformExponentiationInSource,
    ChainedExponentiation
} from './silent-semantic-changes/exponentiation-associativity';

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
} from './silent-semantic-changes/assert-and-panic';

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
} from './silent-semantic-changes/bytes-encoding-check';

// new-restrictions (new restrictions)
export {
    ExplicitTypeConversionUpgrader,
    PayableConversionUpgrader,
    IntBytesConversionUpgrader,
    ContractUintConversionUpgrader,
    AddressBytesConversionUpgrader
} from './new-restrictions/explicit-conversion';

// interface-changes (interface changes)
// No code transformation required
