/**
 * v0.6 → v0.7: Expressions
 * 
 * Breaking changes related to expressions.
 * 
 * Changes:
 * 1. Signed shift operations are no longer allowed:
 *    - Old: Shifting by a negative value was allowed (but reverted at runtime)
 *    - New: Compile-time error
 *    
 *    Example:
 *    ```solidity
 *    // 0.6.x - compiles, but reverts at runtime
 *    int x = -5;
 *    uint y = 100 >> x;
 *    
 *    // 0.7.x - compile-time error
 *    // Fix: use an unsigned type such as x >> uint(256 - y)
 *    ```
 * 
 * 2. Removal of finney/szabo units:
 *    - Old: `1 finney` and `1 szabo` were allowed
 *    - New: Removed (rarely used and harder to read correctly)
 *    
 *    Conversion:
 *    - 1 finney = 0.001 ether = 1e15 wei
 *    - 1 szabo = 0.000001 ether = 1e12 wei
 *    
 *    Alternatives:
 *    - 1 finney → 1e15 or 0.001 ether
 *    - 1 szabo → 1e12 or 0.000001 ether
 *    - Or use gwei: 1 finney = 1000000 gwei
 */

// signed-shift
export {
    SignedShiftUpgrader,
    SignedShiftInfo,
    SignedShiftResult,
    isSignedIntegerType,
    isSignedShiftOperation,
    hasSignedShift,
    getSignedShiftOperations,
    analyzeSignedShifts,
    getHelperFunctionTemplate,
    getHelperFunctionName,
    generateConvertedExpression,
    generateInlineConversion,
    SAFE_LEFT_SHIFT_TEMPLATE,
    SAFE_RIGHT_SHIFT_TEMPLATE
} from './signed-shift';

// finney-szabo
export {
    FinneyAndSzaboUpgrader,
    DenominationInfo,
    DenominationResult,
    FINNEY_EXPONENT,
    SZABO_EXPONENT,
    SUPPORTED_DENOMINATIONS,
    SupportedDenomination,
    isSupportedDenomination,
    getExponent,
    convertToExponential,
    hasFinneyOrSzaboDenomination,
    getDenomination,
    hasFinneyOrSzaboLiterals,
    getFinneyOrSzaboLiterals,
    analyzeDenominations
} from './finney-szabo';
