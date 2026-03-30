/**
 * v0.6 → v0.7: Functions and Events
 * 
 * Breaking changes related to functions and events.
 * 
 * Changes:
 * 1. Constructor visibility is no longer needed:
 *    - Old: `constructor() public { }`
 *    - New: `constructor() { }`
 *    - Abstract contracts no longer need an internal constructor (`abstract` covers that intent)
 * 
 * 2. Virtual functions are banned in libraries:
 *    - Libraries cannot be inherited, so `virtual` has no meaning there
 *    - This is now a compile-time error
 * 
 * 3. Duplicate events are banned:
 *    - Events with the same name and parameter types cannot appear in the same inheritance hierarchy
 * 
 * 4. `using A for B` inheritance is restricted:
 *    - Previously: the effect was inherited
 *    - Now: it is only effective in the contract where it is declared
 *    - Derived contracts must repeat the `using` statement
 * 
 * Example:
 * ```solidity
 * // 0.6.x
 * constructor() public { }
 * 
 * // 0.7.x
 * constructor() { }
 * ```
 */

// constructor-visibility
export {
    ConstructorVisibilityUpgrader,
    ConstructorVisibilityChange,
    ConstructorVisibilityResult,
    needsVisibilityRemoval,
    hasInternalConstructor,
    needsAbstractForConstructor,
    analyzeConstructorVisibility
} from './constructor-visibility';

// library-virtual
export {
    LibraryVirtualUpgrader,
    LibraryVirtualChange,
    LibraryVirtualResult,
    isLibrary,
    needsVirtualRemoval,
    hasVirtualFunctions,
    analyzeLibraryVirtual,
    getVirtualFunctions
} from './library-virtual';

// duplicate-events
export {
    DuplicateEventsUpgrader,
    EventSignature,
    DuplicateEventInfo,
    DuplicateEventsResult,
    getEventSignatureString,
    normalizeEventTypeName,
    hasDuplicateEvents,
    getDuplicateEvents,
    analyzeDuplicateEvents
} from './duplicate-events';

// using-for-inheritance
export {
    UsingForInheritanceUpgrader,
    UsingForInfo,
    UsingForAddition,
    UsingForInheritanceResult,
    getUsingForSignature,
    needsUsingForAddition,
    getMissingUsingDirectives,
    analyzeUsingForInheritance
} from './using-for-inheritance';
