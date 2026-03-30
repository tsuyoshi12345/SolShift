/**
 * Deprecated constructor-related features
 *
 * Constructor changes in Solidity 0.5.
 */

// Constructor declarations (function Name() → constructor)
export { ConstructorUpgrader, SolidityVersionUpgrader } from './constructor';

// No bare base-constructor calls, no duplicate argument specification, stricter argument validation
export { BaseConstructorUpgrader } from './base-constructor';
