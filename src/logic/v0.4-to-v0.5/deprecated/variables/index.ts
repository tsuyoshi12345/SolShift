/**
 * Deprecated variable-related features
 * 
 * Variable declarations and usages disallowed in Solidity 0.5
 */

// Empty struct declarations are disallowed
export { EmptyStructUpgrader } from './empty-struct';

// The var keyword is disallowed
export { VarToExplicitTypeUpgrader } from './var-to-explicit-type';

// Assignments between tuples with different component counts are disallowed
export { TupleAssignmentUpgrader, countReturnValues, extractTupleTypes } from './tuple-assignment';

// Constant values that are not compile-time constants are disallowed
export { NonCompileTimeConstantUpgrader, isCompileTimeConstant } from './non-compile-time-constant';

// Uninitialized storage variables are disallowed
export { UninitializedStorageUpgrader, canBeInMemory, isLocalVariable, isInsideFunction } from './uninitialized-storage';

// Empty tuple components are disallowed
export { EmptyComponentUpgrader, getDefaultValueForType, extractTupleElementTypes } from './empty-component';

// Detection of cyclic dependencies in variables and structs is limited to 256 levels
export { RecursiveStructUpgrader } from './recursive-struct';

// Zero-length fixed-size arrays are disallowed
export { ZeroLengthArrayUpgrader } from './zero-length-array';
