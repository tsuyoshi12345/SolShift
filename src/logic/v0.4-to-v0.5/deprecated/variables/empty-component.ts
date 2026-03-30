/**
 * Empty component completion upgrader
 *
 * As of Solidity 0.5, empty slots represented only by commas are no longer allowed
 * when initializing arrays or structs. Those gaps must be filled with default values.
 *
 * Original change note:
 *   Empty tuple components are no longer allowed.
 *
 * Transformation examples:
 *   [1, , 3]                    → [1, 0, 3]
 *   MyStruct(1, , "test")       → MyStruct(1, 0, "test")
 *   (a, , c) = getTuple()       → (a, b, c) = getTuple() // warns if a variable declaration is required
 *
 * Default values:
 *   uint/int types → 0
 *   bool      → false
 *   address   → address(0)
 *   bytes     → ""
 *   string    → ""
 *   bytes1-32 → 0x00...
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *       "Disallow omitting tuple components"
 */
import {
    ASTContext,
    ASTNode,
    Assignment,
    TupleExpression,
    FunctionCall,
    Literal,
    LiteralKind,
    VariableDeclarationStatement
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Get literal metadata for the default value of a given type string.
 * @param typeString - Type string such as "uint256", "bool", or "address"
 * @returns Literal info { kind, value, hexValue, typeString }
 */
function getDefaultValueForType(typeString: string): {
    kind: LiteralKind;
    value: string;
    hexValue: string;
    typeString: string;
} | null {
    if (!typeString) {
        return null;
    }

    const normalizedType = typeString.trim().toLowerCase();

    // Check array types first, before other cases.
    if (normalizedType.endsWith('[]') || normalizedType.includes('[')) {
        // The default array value is an empty array, but that is hard to express as a literal.
        // Return null and let the caller warn if needed.
        return null;
    }

    // Structs, contracts, and other composite types cannot be represented as literals.
    if (normalizedType.startsWith('struct ') || normalizedType.startsWith('contract ')) {
        return null;
    }

    // uint/int family (uint, uint8, uint16, ..., uint256)
    if (normalizedType.startsWith('uint') || normalizedType.startsWith('int')) {
        return {
            kind: LiteralKind.Number,
            value: '0',
            hexValue: '30', // ASCII '0'
            typeString: typeString
        };
    }

    // bool
    if (normalizedType === 'bool') {
        return {
            kind: LiteralKind.Bool,
            value: 'false',
            hexValue: '66616c7365', // ASCII 'false'
            typeString: 'bool'
        };
    }

    // address
    if (normalizedType === 'address' || normalizedType === 'address payable') {
        return {
            kind: LiteralKind.Number,
            value: '0',
            hexValue: '30',
            typeString: typeString
        };
    }

    // bytes (dynamic)
    if (normalizedType === 'bytes') {
        return {
            kind: LiteralKind.String,
            value: '',
            hexValue: '',
            typeString: 'bytes'
        };
    }

    // string
    if (normalizedType === 'string' || normalizedType === 'string memory' || normalizedType === 'string storage') {
        return {
            kind: LiteralKind.String,
            value: '',
            hexValue: '',
            typeString: 'string'
        };
    }

    // bytes1 - bytes32 (fixed-size)
    const bytesMatch = normalizedType.match(/^bytes(\d+)$/);
    if (bytesMatch) {
        const size = parseInt(bytesMatch[1], 10);
        if (size >= 1 && size <= 32) {
            return {
                kind: LiteralKind.Number,
                value: '0',
                hexValue: '30',
                typeString: typeString
            };
        }
    }

    // enum (represented as numeric 0)
    if (normalizedType.startsWith('enum ')) {
        return {
            kind: LiteralKind.Number,
            value: '0',
            hexValue: '30',
            typeString: typeString
        };
    }

    // Other composite types also cannot be represented as literals.
    return null;
}

/**
 * Extract each element type from a tuple type string.
 * Example: "tuple(uint256,bool,string)" → ["uint256", "bool", "string"]
 */
function extractTupleElementTypes(typeString: string): string[] {
    const tupleMatch = typeString.match(/^tuple\((.*)\)$/);
    if (!tupleMatch) return [];

    const inner = tupleMatch[1];
    if (!inner || inner.trim() === '') return [];

    const types: string[] = [];
    let depth = 0;
    let current = '';

    for (const char of inner) {
        if (char === '(' || char === '[') {
            depth++;
            current += char;
        } else if (char === ')' || char === ']') {
            depth--;
            current += char;
        } else if (char === ',' && depth === 0) {
            types.push(current.trim());
            current = '';
        } else {
            current += char;
        }
    }

    if (current.trim()) {
        types.push(current.trim());
    }

    return types;
}

export class EmptyComponentUpgrader extends BaseASTUpgrader<TupleExpression> {
    readonly name = 'EmptyComponentUpgrader';
    readonly description = 'Fill empty tuple/array components with default values';

    // Track tuples that were modified.
    private modifiedTuples: Set<number> = new Set();
    // Track cases that produced warnings.
    private warnings: Map<number, string> = new Map();

    /**
     * Support TupleExpression nodes.
     */
    isSupportedNode(node: ASTNode): node is TupleExpression {
        return node instanceof TupleExpression;
    }

    /**
     * Fill empty components with default values.
     */
    process(node: TupleExpression, context: ASTContext): void {
        // Handle inline arrays separately.
        if (node.isInlineArray) {
            this.processInlineArray(node, context);
        } else {
            // Regular tuple expression
            this.processTuple(node, context);
        }
    }

    /**
     * Process an inline array.
     * [1, , 3] → [1, 0, 3]
     */
    private processInlineArray(node: TupleExpression, context: ASTContext): void {
        const components = node.vOriginalComponents;
        
        // Skip when there are no null components.
        if (!components.some(c => c === null)) {
            return;
        }

        // Infer the element type from typeString.
        // Example: "uint256[3] memory" → "uint256"
        let elementType = 'uint256'; // Default
        const typeMatch = node.typeString.match(/^([^\[]+)\[/);
        if (typeMatch) {
            elementType = typeMatch[1].trim();
        }

        // Replace null entries with default values.
        let modified = false;
        for (let i = 0; i < components.length; i++) {
            if (components[i] === null) {
                const defaultInfo = getDefaultValueForType(elementType);
                if (defaultInfo) {
                    const literal = this.createLiteral(context, defaultInfo);
                    if (literal) {
                        (components as any)[i] = literal;
                        modified = true;
                    }
                } else {
                    this.warnings.set(node.id, 
                        `Cannot create default value for type '${elementType}' at index ${i}`
                    );
                }
            }
        }

        if (modified) {
            this.modifiedTuples.add(node.id);
            console.log(
                `EmptyComponentUpgrader: Filled empty component(s) in inline array ` +
                `with default value for type '${elementType}'`
            );
        }
    }

    /**
     * Process a tuple expression.
     * Handles cases such as (a, , c).
     *
     * Note: In tuples on the left-hand side of an assignment, a null component
     * means "discard the value at this position", which is still valid in v0.5.
     * Example: (, markets[asset].rate) = getRate() is still legal in v0.5.
     */
    private processTuple(node: TupleExpression, context: ASTContext): void {
        const components = node.vOriginalComponents;
        
        // Skip when there are no null components.
        if (!components.some(c => c === null)) {
            return;
        }

        // Skip tuples on the left-hand side of assignments because null means discarding a value.
        if (this.isAssignmentLHS(node)) {
            return;
        }

        // Resolve the type of each tuple element.
        const elementTypes = extractTupleElementTypes(node.typeString);
        
        // Replace null entries with default values.
        let modified = false;
        for (let i = 0; i < components.length; i++) {
            if (components[i] === null) {
                const elementType = elementTypes[i] || 'uint256';
                const defaultInfo = getDefaultValueForType(elementType);
                if (defaultInfo) {
                    const literal = this.createLiteral(context, defaultInfo);
                    if (literal) {
                        (components as any)[i] = literal;
                        modified = true;
                    }
                } else {
                    this.warnings.set(node.id,
                        `Cannot create default value for type '${elementType}' at index ${i}`
                    );
                }
            }
        }

        if (modified) {
            this.modifiedTuples.add(node.id);
            console.log(
                `EmptyComponentUpgrader: Filled empty component(s) in tuple expression`
            );
        }
    }

    /**
     * Check whether the tuple appears on the left-hand side of an assignment.
     * Returns true for Assignment.vLeftHandSide or tuple-like declaration contexts.
     */
    private isAssignmentLHS(node: TupleExpression): boolean {
        const parent = node.parent;
        if (!parent) return false;

        // Left-hand side of an Assignment
        if (parent instanceof Assignment && parent.vLeftHandSide === node) {
            return true;
        }

        // Part of a VariableDeclarationStatement, which is effectively also an LHS context.
        // TupleExpression rarely appears as a direct child there because vDeclarations manages it.
        if (parent instanceof VariableDeclarationStatement) {
            return true;
        }

        return false;
    }

    /**
        * Create a literal node.
     */
    private createLiteral(
        context: ASTContext,
        info: { kind: LiteralKind; value: string; hexValue: string; typeString: string }
    ): Literal | null {
        try {
            const newId = this.getNextId(context);
            return new Literal(
                newId,
                '0:0:0', // src
                info.typeString,
                undefined, // typeIdentifier
                info.kind,
                info.hexValue,
                info.value,
                undefined // subdenomination
            );
        } catch (e) {
            console.warn(`EmptyComponentUpgrader: Failed to create literal: ${e}`);
            return null;
        }
    }

    /**
        * Get the next available ID.
     */
    private getNextId(context: ASTContext): number {
        try {
            const lastId = (context as any).lastId || (context as any)._lastId || 1000000;
            return lastId + 1;
        } catch {
            return 1000000;
        }
    }

    /**
        * Check whether any modifications were made.
     */
    hasModifications(): boolean {
        return this.modifiedTuples.size > 0;
    }

    /**
        * Get the list of modified tuple IDs.
     */
    getModifiedTupleIds(): number[] {
        return Array.from(this.modifiedTuples);
    }

    /**
        * Get collected warnings.
     */
    getWarnings(): Map<number, string> {
        return new Map(this.warnings);
    }

    /**
     * Reset internal state.
     */
    reset(): void {
        this.modifiedTuples.clear();
        this.warnings.clear();
    }
}

// Export utility functions.
export { getDefaultValueForType, extractTupleElementTypes };
