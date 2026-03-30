/**
 * Explicit requirements
 *
 * Features that require explicit declarations in Solidity 0.5.
 */

// Explicit function visibility.
export { ExplicitVisibilityUpgrader } from './explicit-visibility';

// Data location annotations.
export { DataLocationUpgrader } from './data-location';

// Changes in how contract types are handled.
export { ContractAddressMemberUpgrader } from './contract-address-member';

// Implicit conversion from contract types to address is no longer allowed.
export { ContractToAddressUpgrader } from './contract-to-address';

// Stricter type conversions.
export { ContractTypeConversionUpgrader } from './contract-type-conversion';

// Introduction of address payable (convert variable declarations to address payable).
// Targets variables used in selfdestruct, transfer, send, and call.value.
export { AddressPayableUpgrader } from './address-payable';

// Route casts to contracts with payable fallbacks through address(uint160()).
export { PayableFallbackCastUpgrader } from './payable-fallback-cast';

// Direct conversions between differently sized types.
export { BytesUintConversionUpgrader } from './bytes-uint-conversion';

// Restrictions around msg.value.
export { MsgValuePayableUpgrader } from './msg-value-payable';
