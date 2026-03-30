/**
 * Changelog-based changes
 *
 * Changes recorded in the Solidity changelog rather than the
 * official Breaking Changes documentation.
 */

// emit keyword required (introduced in 0.4.21, mandatory in 0.5.0)
export { EmitEventUpgrader } from './emit-event';

// Resolve duplicate identifier declarations (public state variable vs same-named function)
export { IdentifierAlreadyDeclaredUpgrader } from './identifier-already-declared';

// Normalize address literals to EIP-55 checksum form (validation became mandatory in 0.5.0)
export { AddressChecksumUpgrader } from './address-checksum';

// Remove pragma experimental directives such as "v0.5.0"
export { RemovePragmaExperimentalUpgrader } from './remove-pragma-experimental';
