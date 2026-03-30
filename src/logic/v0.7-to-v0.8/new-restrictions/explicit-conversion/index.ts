/**
 * explicit-conversion/index.ts
 * 
 * Upgraders for Solidity 0.8 explicit type-conversion restrictions
 * 
 * Breaking Changes (0.8.0):
 * - A cast may change at most one of sign, width, or type category
 * - If multiple changes are needed, an intermediate type is required
 * 
 * Examples:
 * - uint16(int8(-1)) → uint16(int16(int8(-1)))
 * - address(uint256(123)) → address(uint160(uint256(123)))
 * - uint(myAddr) → uint(uint160(myAddr))
 * - uint256(MyContract) → uint256(uint160(address(MyContract)))
 * - payable(uint160(x)) → payable(address(uint160(x)))
 * - payable(bytes20(x)) → payable(address(bytes20(x)))
 */

export { ExplicitTypeConversionUpgrader } from './explicit-type-conversion';
export { PayableConversionUpgrader } from './payable-conversion';
export { IntBytesConversionUpgrader } from './int-bytes-conversion';
export { ContractUintConversionUpgrader } from './contract-uint-conversion';
export { AddressBytesConversionUpgrader } from './address-bytes-conversion';
