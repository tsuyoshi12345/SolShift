/**
 * var to explicit type upgrader
 *
 * Replaces the deprecated var keyword in Solidity 0.5
 * with an explicit type based on the inferred typeString.
 *
 * Original change note:
 *   Avoiding the var keyword improves explicitness.
 *   Declarations of multiple variables with mismatched value counts are no longer allowed.
 *
 * Transformation examples:
 *   var x = 10;        → uint256 x = 10;
 *   var (a, b) = foo() → (uint256 a, bool b) = foo()
 */
import {
    ASTContext,
    ASTNode,
    ElementaryTypeName,
    UserDefinedTypeName,
    ArrayTypeName,
    VariableDeclaration
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Mapping of primitive types (typeString → Solidity type name).
 */
const ELEMENTARY_TYPES = new Set([
    'uint8', 'uint16', 'uint24', 'uint32', 'uint40', 'uint48', 'uint56', 'uint64',
    'uint72', 'uint80', 'uint88', 'uint96', 'uint104', 'uint112', 'uint120', 'uint128',
    'uint136', 'uint144', 'uint152', 'uint160', 'uint168', 'uint176', 'uint184', 'uint192',
    'uint200', 'uint208', 'uint216', 'uint224', 'uint232', 'uint240', 'uint248', 'uint256',
    'int8', 'int16', 'int24', 'int32', 'int40', 'int48', 'int56', 'int64',
    'int72', 'int80', 'int88', 'int96', 'int104', 'int112', 'int120', 'int128',
    'int136', 'int144', 'int152', 'int160', 'int168', 'int176', 'int184', 'int192',
    'int200', 'int208', 'int216', 'int224', 'int232', 'int240', 'int248', 'int256',
    'bytes1', 'bytes2', 'bytes3', 'bytes4', 'bytes5', 'bytes6', 'bytes7', 'bytes8',
    'bytes9', 'bytes10', 'bytes11', 'bytes12', 'bytes13', 'bytes14', 'bytes15', 'bytes16',
    'bytes17', 'bytes18', 'bytes19', 'bytes20', 'bytes21', 'bytes22', 'bytes23', 'bytes24',
    'bytes25', 'bytes26', 'bytes27', 'bytes28', 'bytes29', 'bytes30', 'bytes31', 'bytes32',
    'bool', 'address', 'string', 'bytes'
]);

/**
 * Normalize a typeString by stripping modifiers such as storage pointer.
 * "struct Foo.Bar storage pointer" → "struct Foo.Bar"
 * "string storage pointer" → "string"
 */
function normalizeTypeString(typeString: string): { normalized: string; storageLocation: string | null } {
    // Strip modifiers such as "storage pointer", "storage ref", and "memory".
    const storageMatch = typeString.match(/\s+(storage\s+pointer|storage\s+ref|storage|memory|calldata)\s*$/);
    if (storageMatch) {
        const location = storageMatch[1].replace(/\s+pointer|\s+ref/g, '').trim();
        return {
            normalized: typeString.slice(0, storageMatch.index!).trim(),
            storageLocation: location
        };
    }
    return { normalized: typeString, storageLocation: null };
}

/**
 * Parse a typeString and extract the type name and typeIdentifier.
 */
function parseTypeString(typeString: string): { typeName: string; typeIdentifier: string; storageLocation: string | null } {
    // "uint256" → { typeName: "uint256", typeIdentifier: "t_uint256" }
    // "address" → { typeName: "address", typeIdentifier: "t_address" }
    // "address payable" → { typeName: "address payable", typeIdentifier: "t_address_payable" }
    // "contract Foo" → { typeName: "Foo", typeIdentifier: "t_contract$_Foo_$..." }
    // "struct Foo.Bar" → { typeName: "Foo.Bar", typeIdentifier: "t_struct$_Bar_$..." }
    // "struct Foo.Bar storage pointer" → { typeName: "Foo.Bar", storageLocation: "storage" }
    
    // Normalize modifiers such as storage pointer first.
    const { normalized, storageLocation } = normalizeTypeString(typeString);
    
    let typeName = normalized;
    let typeIdentifier = `t_${normalized.replace(/\s+/g, '_')}`;
    
    // Contract type
    if (normalized.startsWith('contract ')) {
        typeName = normalized.slice('contract '.length);
        typeIdentifier = `t_contract$_${typeName}_$`;
    }
    // Struct type
    else if (normalized.startsWith('struct ')) {
        typeName = normalized.slice('struct '.length);
        typeIdentifier = `t_struct$_${typeName.replace('.', '_')}_$`;
    }
    // Enum type
    else if (normalized.startsWith('enum ')) {
        typeName = normalized.slice('enum '.length);
        typeIdentifier = `t_enum$_${typeName.replace('.', '_')}_$`;
    }
    
    return { typeName, typeIdentifier, storageLocation };
}

/**
 * Check whether a type is an array and extract the base type.
 */
function parseArrayType(typeString: string): { isArray: boolean; baseType: string; dimensions: string } {
    // "uint256[]" → { isArray: true, baseType: "uint256", dimensions: "[]" }
    // "uint256[][]" → { isArray: true, baseType: "uint256[]", dimensions: "[]" }
    // "uint256[10]" → { isArray: true, baseType: "uint256", dimensions: "[10]" }
    
    const match = typeString.match(/^(.+?)(\[[\d]*\])$/);
    if (match) {
        return { isArray: true, baseType: match[1], dimensions: match[2] };
    }
    return { isArray: false, baseType: typeString, dimensions: '' };
}

export class VarToExplicitTypeUpgrader extends BaseASTUpgrader<VariableDeclaration> {
    readonly name = 'VarToExplicitTypeUpgrader';
    readonly description = 'Replace the var keyword with an explicit type';

    isSupportedNode(node: ASTNode): node is VariableDeclaration {
        return node instanceof VariableDeclaration;
    }

    process(node: VariableDeclaration, context: ASTContext): void {
        // Skip if vType already exists, since the declaration is not var.
        if (node.vType) return;

        // Extract type information from typeString.
        const typeString = node.typeString;
        if (!typeString) return;

        // Normalize modifiers such as storage pointer and extract storageLocation.
        const { normalized, storageLocation } = normalizeTypeString(typeString);

        // Create the type node using the normalized typeString.
        const typeNode = this.createTypeNode(normalized, node.src, context);
        if (typeNode) {
            (node as any).vType = typeNode;
            
            // Set storageLocation if it has not already been assigned.
            if (storageLocation && (!node.storageLocation || node.storageLocation === 'default')) {
                (node as any).storageLocation = storageLocation;
            }
        }
    }

    /**
     * Create an appropriate TypeName node from typeString.
     * Note: typeString is expected to be normalized already.
     */
    private createTypeNode(
        typeString: string,
        src: string,
        context: ASTContext
    ): ASTNode | undefined {
        let nextId = context.lastId + 1;
        
        // Normalize modifiers such as storage pointer first, just in case.
        const { normalized } = normalizeTypeString(typeString);
        const cleanTypeString = normalized;

        // Check for array types.
        const arrayInfo = parseArrayType(cleanTypeString);
        if (arrayInfo.isArray) {
            // Recursively create the node for the base type.
            const baseTypeNode = this.createTypeNode(arrayInfo.baseType, src, context);
            if (!baseTypeNode) return undefined;

            const arrayTypeNode = new ArrayTypeName(
                nextId++,
                src,
                cleanTypeString,
                `t_array$_${arrayInfo.baseType}_$dyn`,
                baseTypeNode as any
            );
            context.register(arrayTypeNode);
            return arrayTypeNode;
        }

        // Check primitive types.
        const { typeName, typeIdentifier } = parseTypeString(cleanTypeString);

        if (ELEMENTARY_TYPES.has(typeName) || typeName === 'address payable') {
            const stateMutability = typeName === 'address payable' ? 'payable' : 'nonpayable';
            const elementaryName = typeName === 'address payable' ? 'address' : typeName;
            
            const elementaryType = new ElementaryTypeName(
                nextId++,
                src,
                cleanTypeString,
                typeIdentifier,
                elementaryName,
                stateMutability
            );
            context.register(elementaryType);
            return elementaryType;
        }

        // User-defined types (contract, struct, enum)
        if (cleanTypeString.startsWith('contract ') || 
            cleanTypeString.startsWith('struct ') || 
            cleanTypeString.startsWith('enum ')) {
            
            const userDefinedType = new UserDefinedTypeName(
                nextId++,
                src,
                cleanTypeString,
                typeIdentifier,
                typeName,
                -1 // referencedDeclaration (-1 when unresolved)
            );
            context.register(userDefinedType);
            return userDefinedType;
        }

        // Function types are complex, so only warn and require manual handling.
        if (cleanTypeString.startsWith('function')) {
            console.warn(`[VarToExplicitType] Automatic conversion of function types is not supported: ${cleanTypeString}`);
            return undefined;
        }

        // For all other types, fall back to ElementaryTypeName.
        const fallbackType = new ElementaryTypeName(
            nextId++,
            src,
            cleanTypeString,
            typeIdentifier,
            typeName
        );
        context.register(fallbackType);
        return fallbackType;
    }
}
