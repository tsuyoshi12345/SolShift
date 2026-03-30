/**
 * v0.6 → v0.7: Inline Assembly Changes
 * 
 * Breaking changes related to inline assembly (Yul).
 * 
 * Changes:
 * 1. Dot (`.`) notation is no longer allowed:
 *    - User-defined function and variable names can no longer use `.`
 *    - It is still valid in Yul-only mode
 * 
 * 2. Storage pointer access syntax changed:
 *    - Old: x_slot, x_offset (underscore)
 *    - New: x.slot, x.offset (dot)
 *    
 *    Example:
 *    ```solidity
 *    // 0.6.x
 *    assembly {
 *        let s := x_slot
 *        let o := x_offset
 *    }
 *    
 *    // 0.7.x
 *    assembly {
 *        let s := x.slot
 *        let o := x.offset
 *    }
 *    ```
 */

// Export upgraders
export { AssemblyDotToUnderscoreUpgrader, convertAssemblyIdentifiers } from './assembly-dot-to-underscore';
export { StorageSlotOffsetUpgrader, convertStorageAccess } from './storage-slot-offset';
export { AssemblyFunctionScopeUpgrader } from './assembly-function-scope';
