/**
 * v0.6 → v0.7: Removal of Unused or Unsafe Features
 * 
 * Features removed to improve safety or reduce confusing behavior.
 * 
 * Subcategories:
 * - mappings-outside-storage/  : mappings outside storage
 * - functions-and-events/      : functions and events
 * - expressions/               : expressions
 * - declarations/              : declarations
 */

// mappings-outside-storage
export {
    MappingStructMemoryUpgrader,
    ShadowStructInfo,
    StructMemberInfo,
    SignatureChange,
    generateShadowStruct,
    generateCopyFunction,
    generateFullConversion,
    MappingStructAssignmentUpgrader,
    ExpandedAssignment,
    MemberTypeInfo,
    AssignmentExpansionResult,
    expandStructAssignment,
    needsAssignmentExpansion,
    getExpansionSummary
} from './mappings-outside-storage';

// functions-and-events
export {
    ConstructorVisibilityUpgrader,
    ConstructorVisibilityChange,
    ConstructorVisibilityResult,
    needsVisibilityRemoval,
    hasInternalConstructor,
    needsAbstractForConstructor,
    analyzeConstructorVisibility,
    LibraryVirtualUpgrader,
    LibraryVirtualChange,
    LibraryVirtualResult,
    isLibrary,
    needsVirtualRemoval,
    hasVirtualFunctions,
    analyzeLibraryVirtual,
    getVirtualFunctions
} from './functions-and-events';

// expressions
// export { SignedShiftUpgrader } from './removal-of-unused-unsafe/expressions/signed-shift';
// export { FinneySzaboUpgrader } from './removal-of-unused-unsafe/expressions/finney-szabo';

// declarations
// export { VarKeywordUpgrader } from './declarations/var-keyword';
