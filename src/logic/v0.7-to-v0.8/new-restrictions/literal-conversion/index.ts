/**
 * New restrictions on explicit literal conversions
 * 
 * Changes in Solidity 0.8.0:
 * - Explicit conversions from literals to types became stricter
 * - Conversions with out-of-range values or loss of precision are not allowed
 * - Explicit conversion to address from negative literals or literals larger than type(uint160).max is disallowed
 * - Conversions to integer types are allowed only within the range of type(T).min and type(T).max
 * 
 * Example:
 * ```solidity
 * // Before (0.7.x) - allowed
 * uint8 x = uint8(300);      // overflow
 * int8 y = int8(-200);       // out of range
 * address a = address(-1);   // negative literal
 * uint max = uint(-1);       // max-value idiom
 * enum Status { A, B }
 * Status s = Status(5);      // out of range
 * address b = address(123);  // becomes address (non-payable)
 * 
 * // After (0.8.x) - error or transformed
 * // TypeError: Explicit type conversion not allowed
 * // → uint(-1) is transformed to type(uint256).max
 * // → Status(5) is transformed to a temporary variable + assembly
 * // → address(123) is transformed to payable(123) (preserving the payable type)
 * ```
 */

export { AddressLiteralConversionUpgrader } from './address-literal-conversion';
export { IntLiteralConversionUpgrader } from './int-literal-conversion';
export { EnumLiteralConversionUpgrader } from './enum-literal-conversion';
export { AddressPayableConversionUpgrader } from './address-payable-conversion';
