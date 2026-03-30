/**
 * Data location upgrader
 * Adds explicit data locations (memory/storage/calldata) to
 * reference-type parameters (arrays, structs, mappings, string, bytes).
 *
 * Example transformations:
 *   function foo(uint[] data) -> function foo(uint[] memory data)
 *   function bar(string name) -> function bar(string memory name)
 */
import {
    FunctionDefinition,
    VariableDeclaration,
    ParameterList,
    StructDefinition,
    EventDefinition,
    ASTNode,
    ASTContext,
    FunctionVisibility
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Check whether a type is a reference type.
 * Reference types: arrays (dynamic and fixed-size), mappings, structs, string, bytes.
 */
function isReferenceType(typeString: string | undefined): boolean {
    if (!typeString) return false;
    
    // Array types: uint[], address[], bytes32[], uint256[2], etc.
    // Match both dynamic arrays [] and fixed-size arrays [n].
    if (/\[\d*\]/.test(typeString)) return true;
    
    // Mapping type.
    if (typeString.startsWith('mapping')) return true;
    
    // Struct type (contract.StructName or StructName).
    if (typeString.includes('struct ')) return true;
    
    // String type.
    if (typeString === 'string' || typeString.startsWith('string ')) return true;
    
    // Bytes type (bytes1-32 are value types, so exclude them).
    // Match only plain bytes or variants like bytes memory.
    if (typeString === 'bytes' || /^bytes\s/.test(typeString)) return true;
    
    return false;
}

// Check whether the type is a struct, array, or mapping.
function isStructArrayOrMapping(typeString: string | undefined): boolean {
    if (!typeString) return false;

    // Array type (dynamic or fixed-size).
    if (/\[\d*\]/.test(typeString)) return true;
    if (typeString.startsWith('mapping')) return true;
    if (typeString.includes('struct ')) return true;

    return false;
}

/**
 * Check whether the data location is omitted.
 */
function needsDataLocation(storageLocation: string | undefined): boolean {
    return !storageLocation || 
           storageLocation === 'default' || 
           storageLocation === '';
}

/**
 * Decide the default data location based on the surrounding function.
 * - Parameters of external functions: calldata (required in 0.5.0+)
 * - Parameters of other functions: memory
 * - Local variables: storage for structs/arrays/mappings, memory otherwise
 */
function getDefaultDataLocation(
    node: VariableDeclaration,
    typeString: string | undefined
): string {
    // State variables are always storage.
    if (node.stateVariable) {
        return 'storage';
    }

    // Function parameters and return values.
    const parent = node.parent;
    const grand = parent?.parent;
    if (parent instanceof ParameterList && grand instanceof FunctionDefinition) {
        // Parameters of external functions use calldata in 0.5+.
        // Return values still use memory.
        const func = grand as FunctionDefinition;
        const isParameter = func.vParameters === parent;
        const isExternal = func.visibility === FunctionVisibility.External || 
                          (func as any).visibility === 'external';
        
        if (isParameter && isExternal) {
            return 'calldata';
        }
        return 'memory';
    }

    // Local variables: structs/arrays/mappings use storage; other reference types use memory.
    if (isStructArrayOrMapping(typeString)) {
        return 'storage';
    }

    return 'memory';
}

export class DataLocationUpgrader extends BaseASTUpgrader<VariableDeclaration> {
    readonly name = 'DataLocationUpgrader';
    readonly description = 'Make data locations explicit on reference-type variables';

    isSupportedNode(node: ASTNode): node is VariableDeclaration {
        return node instanceof VariableDeclaration;
    }

    process(node: VariableDeclaration, context: ASTContext): void {
        const typeString = node.typeString || (node as any).vType?.typeString;

        // Skip non-reference types.
        if (!isReferenceType(typeString)) {
            return;
        }

        // Do not add data locations to event parameters or struct members.
        const parent = node.parent;
        const grand = parent?.parent;
        if (parent instanceof ParameterList && grand instanceof EventDefinition) {
            return;
        }
        // Struct member: skip when the parent is a StructDefinition.
        if (parent instanceof StructDefinition) {
            return;
        }
        if (grand instanceof StructDefinition) {
            return;
        }

        // Skip if the data location is already specified.
        if (!needsDataLocation(node.storageLocation)) {
            return;
        }

        const location = getDefaultDataLocation(node, typeString);
        (node as any).storageLocation = location;
        
        console.log(`[APPLIED] DataLocationUpgrader: added ${location} to ${node.name || 'param'}`);
    }
}
