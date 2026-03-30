/**
 * v0.6 → v0.7: Mappings Outside Storage
 * 
 * Usage restrictions for structs and arrays that contain mappings.
 * 
 * Changes:
 * 1. Structs/arrays containing mappings can only be used in storage:
 *    - Previously: mapping members in memory were skipped implicitly (confusing)
 *    - Now: compile-time error
 * 
 * 2. Assignment restrictions for storage values containing mappings:
 *    - Previously: mappings were skipped implicitly (misleading)
 *    - Now: compile-time error
 * 
 * Example:
 * ```solidity
 * struct Data {
 *     mapping(uint => uint) values;
 *     uint count;
 * }
 * 
 * // 0.6.x - compiles (mapping is skipped)
 * // 0.7.x - compile-time error
 * function bad() public {
 *     Data memory d;  // Error: mapping cannot be used in memory
 * }
 * ```
 * 
 * Possible fixes:
 * - Change memory usage to storage
 * - Or use a separate struct that does not contain mappings
 */

// Export upgraders
export {
    MappingStructMemoryUpgrader,
    ShadowStructInfo,
    StructMemberInfo,
    SignatureChange,
    generateShadowStruct,
    generateCopyFunction,
    generateFullConversion
} from './mapping-struct-memory';

export {
    MappingStructAssignmentUpgrader,
    ExpandedAssignment,
    MemberTypeInfo,
    AssignmentExpansionResult,
    expandStructAssignment,
    needsAssignmentExpansion,
    getExpansionSummary
} from './mapping-struct-assignment';
