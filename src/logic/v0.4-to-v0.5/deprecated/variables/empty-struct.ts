/**
 * Empty struct upgrader
 *
 * As of Solidity 0.5, empty structs are disallowed.
 * A dummy member must be added.
 *
 * Original change note:
 *   Declaring empty structs is disallowed for clarity.
 *
 * Transformation examples:
 *   struct MyStruct {}           → struct MyStruct { bool _dummy; }
 *   struct EmptyData {}          → struct EmptyData { bool _dummy; }
 *
 * Note: Constructor calls for empty structs (MyStruct())
 *       require separate handling as FunctionCall nodes.
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *       "Structs can be empty."
 */
import {
    ASTContext,
    ASTNode,
    StructDefinition,
    VariableDeclaration,
    ElementaryTypeName,
    DataLocation,
    Mutability,
    StateVariableVisibility
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class EmptyStructUpgrader extends BaseASTUpgrader<StructDefinition> {
    readonly name = 'EmptyStructUpgrader';
    readonly description = 'Add dummy member to empty struct (struct S {} → struct S { bool _dummy; })';

    // Track struct names that received an added dummy member.
    private emptyStructNames: Set<string> = new Set();

    isSupportedNode(node: ASTNode): node is StructDefinition {
        return node instanceof StructDefinition;
    }

    process(node: StructDefinition, context: ASTContext): void {
        // Skip when members already exist.
        if (node.vMembers.length > 0) {
            return;
        }

        // Record the empty struct.
        this.emptyStructNames.add(node.name);

        // Create and append the dummy member: bool _dummy;
        const dummyMember = this.createDummyMember(context, node);
        
        if (dummyMember) {
            // Append the member through StructDefinition.children.
            (node as any).appendChild(dummyMember);
        }
    }

    /**
     * Create the dummy member (bool _dummy).
     */
    private createDummyMember(context: ASTContext, parent: StructDefinition): VariableDeclaration | null {
        try {
            // Generate a new ID by taking the maximum known context ID plus one.
            const newId = this.getNextId(context);
            
            // ElementaryTypeName for 'bool'
            // Constructor: (id, src, typeString, typeIdentifier, name, stateMutability?)
            const boolType = new ElementaryTypeName(
                newId,
                '0:0:0',     // src
                'bool',      // typeString
                't_bool',    // typeIdentifier
                'bool'       // name
                // stateMutability is omitted because it is unnecessary for bool.
            );
            // Register in the AST context.
            context.register(boolType);

            // VariableDeclaration for '_dummy'
            // Constructor: (id, src, constant, indexed, name, scope, stateVariable, 
            //               storageLocation, visibility, mutability, typeString, 
            //               typeIdentifier, documentation?, typeName?, overrideSpecifier?, 
            //               value?, nameLocation?, raw?)
            const dummyVar = new VariableDeclaration(
                newId + 1,
                '0:0:0', // src
                false,   // constant
                false,   // indexed
                '_dummy', // name
                parent.scope, // scope
                false,   // stateVariable
                DataLocation.Default, // storageLocation
                StateVariableVisibility.Default, // visibility
                Mutability.Mutable, // mutability
                'bool',  // typeString
                't_bool', // typeIdentifier
                undefined, // documentation
                boolType,  // typeName
                undefined, // overrideSpecifier
                undefined, // value
                undefined  // nameLocation
            );
            // Register in the AST context.
            context.register(dummyVar);

            return dummyVar;
        } catch (e) {
            // Return null on failure.
            console.warn(`EmptyStructUpgrader: Failed to create dummy member for ${parent.name}: ${e}`);
            return null;
        }
    }

    /**
     * Get the next available ID.
     */
    private getNextId(context: ASTContext): number {
        // Estimate the maximum ID from the context.
        // In a full implementation, this would use ASTContext.lastId or similar.
        try {
            // Try to read the maximum ID from the context.
            const lastId = (context as any).lastId || (context as any)._lastId || 1000000;
            return lastId + 1;
        } catch {
            return 1000000; // Fallback
        }
    }

    /**
     * Get the list of empty struct names for external consumers.
     */
    getEmptyStructNames(): Set<string> {
        return this.emptyStructNames;
    }
}
