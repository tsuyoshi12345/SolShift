/**
 * Explicit conversions to address always return a non-payable address type
 * 
 * Changes in Solidity 0.8.0:
 * - Explicit conversions to address always return a non-payable address
 * - Use payable(address(...)) when a payable address is required
 * 
 * Example:
 * ```solidity
 * // Before (0.7.x)
 * address addr = address(uint160(123));
 * addr.transfer(1 ether);  // OK
 * 
 * // After (0.8.x)
 * address addr = address(uint160(123));
 * // addr.transfer(1 ether);  // Error: send and transfer are only available for objects of type "address payable"
 * 
 * // Fix
 * address payable addr = payable(address(uint160(123)));
 * addr.transfer(1 ether);  // OK
 * ```
 */

export { UintToAddressPayableUpgrader } from './uint-bytes20-to-address-payable';
export { ContractToAddressPayableUpgrader } from './contract-to-address-payable';
