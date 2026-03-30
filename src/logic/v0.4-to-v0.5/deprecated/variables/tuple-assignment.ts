/**
 * Tuple assignment upgrader
 *
 * As of Solidity 0.5, the left and right sides of a tuple assignment must have
 * matching component counts. Missing slots are filled with empty positions (null).
 *
 * Original change note:
 *   Assignments between tuples with different component counts are no longer allowed.
 *
 * Transformation examples:
 *   (uint a, uint b) = getThree();        → (uint a, uint b, ) = getThree();
 *   (uint x) = getTwoValues();            → (uint x, ) = getTwoValues();
 *   var (a, b) = getThree();              → (uint a, uint b, ) = getThree();
 *
 * Rules:
 * - Positional rule: the left-hand tuple must provide one slot per return value.
 * - Type rule: a variable's type must match the return value placed in that slot.
 * - Leaving a slot empty with a comma means discarding the value in that position.
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *       "Disallow assignment with different component count"
 */
import {
    ASTContext,
    ASTNode,
    Assignment,
    TupleExpression,
    FunctionCall,
    Literal,
    VariableDeclarationStatement,
    Expression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Parse the number of return values from typeString.
 * Example: "tuple(uint256,uint256,string)" -> 3
 *          "uint256" -> 1
 */
function countReturnValues(typeString: string): number {
    if (!typeString) return 0;
    
    // Tuple type: tuple(type1,type2,type3)
    const tupleMatch = typeString.match(/^tuple\((.*)\)$/);
    if (tupleMatch) {
        const inner = tupleMatch[1];
        if (!inner || inner.trim() === '') return 0;
        
        // Count commas while accounting for nested tuples.
        let depth = 0;
        let count = 1;
        for (const char of inner) {
            if (char === '(' || char === '[') depth++;
            else if (char === ')' || char === ']') depth--;
            else if (char === ',' && depth === 0) count++;
        }
        return count;
    }
    
    // Non-tuple types count as a single return value.
    return 1;
}

/**
 * Extract the type of each tuple element from typeString.
 * Example: "tuple(uint256,uint256,string)" -> ["uint256", "uint256", "string"]
 */
function extractTupleTypes(typeString: string): string[] {
    const tupleMatch = typeString.match(/^tuple\((.*)\)$/);
    if (!tupleMatch) return [typeString];
    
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

export class TupleAssignmentUpgrader extends BaseASTUpgrader<Assignment | VariableDeclarationStatement> {
    readonly name = 'TupleAssignmentUpgrader';
    readonly description = 'Match tuple assignment component count (left = right side)';

    // Track assignments that were modified.
    private modifiedAssignments: Set<number> = new Set();

    /**
     * Support Assignment and VariableDeclarationStatement nodes.
     */
    isSupportedNode(node: ASTNode): node is Assignment | VariableDeclarationStatement {
        return node instanceof Assignment || node instanceof VariableDeclarationStatement;
    }

    /**
        * Make tuple assignment component counts match.
     */
    process(node: Assignment | VariableDeclarationStatement, context: ASTContext): void {
        if (node instanceof Assignment) {
            this.processAssignment(node, context);
        } else if (node instanceof VariableDeclarationStatement) {
            this.processVariableDeclarationStatement(node, context);
        }
    }

    /**
     * Process an Assignment node.
     * Handles assignments such as (a, b) = someFunc().
     */
    private processAssignment(node: Assignment, context: ASTContext): void {
        // Skip when the left-hand side is not a tuple.
        if (!(node.vLeftHandSide instanceof TupleExpression)) {
            return;
        }

        const leftTuple = node.vLeftHandSide as TupleExpression;
        const rightExpr = node.vRightHandSide;

        // Skip inline arrays.
        if (leftTuple.isInlineArray) {
            return;
        }

        // Phase 1: replace literal left-hand components (non-lvalues) with null empty slots.
        // Example: (current_rate, 0) = func() → (current_rate, ) = func()
        this.replaceLiteralLvalues(leftTuple);

        // Get the number of values returned on the right-hand side.
        const rightReturnCount = this.getReturnCount(rightExpr);
        if (rightReturnCount <= 0) {
            return;
        }

        // Count left-hand components.
        const leftComponentCount = leftTuple.vOriginalComponents.length;

        // Skip when the component counts already match.
        if (leftComponentCount === rightReturnCount) {
            return;
        }

        // If the left-hand side has fewer components, append nulls.
        if (leftComponentCount < rightReturnCount) {
            const diff = rightReturnCount - leftComponentCount;
            
            // Append null to vOriginalComponents.
            for (let i = 0; i < diff; i++) {
                leftTuple.vOriginalComponents.push(null);
            }

            this.modifiedAssignments.add(node.id);
            
            console.log(
                `TupleAssignmentUpgrader: Added ${diff} empty slot(s) to tuple assignment ` +
                `(${leftComponentCount} → ${rightReturnCount} components)`
            );
        }
        // Warn when the left-hand side has more components; this is usually already an error.
        else if (leftComponentCount > rightReturnCount) {
            console.warn(
                `TupleAssignmentUpgrader: Warning - Left side has more components (${leftComponentCount}) ` +
                `than right side returns (${rightReturnCount}). This may cause compilation errors.`
            );
        }
    }

    /**
        * Process a VariableDeclarationStatement node.
        * Handles declarations with assignment such as (uint a, uint b) = someFunc().
     */
    private processVariableDeclarationStatement(
        node: VariableDeclarationStatement,
        context: ASTContext
    ): void {
        // Skip when vDeclarations is not an array or is empty.
        if (!node.vDeclarations || node.vDeclarations.length === 0) {
            return;
        }

        // Skip when there is no initializer.
        if (!node.vInitialValue) {
            return;
        }

        // Get the number of values returned on the right-hand side.
        const rightReturnCount = this.getReturnCount(node.vInitialValue);
        if (rightReturnCount <= 1) {
            // No conversion is needed for a single return value.
            return;
        }

        // Count left-hand declarations, including null slots.
        const leftDeclCount = node.vDeclarations.length;

        // Skip when the component counts already match.
        if (leftDeclCount === rightReturnCount) {
            return;
        }

        // If the left-hand side has fewer declarations, append nulls.
        if (leftDeclCount < rightReturnCount) {
            const diff = rightReturnCount - leftDeclCount;
            
            // Append null to vDeclarations (typed as VariableDeclaration | null).
            for (let i = 0; i < diff; i++) {
                (node.vDeclarations as any[]).push(null);
            }

            this.modifiedAssignments.add(node.id);
            
            console.log(
                `TupleAssignmentUpgrader: Added ${diff} empty slot(s) to variable declaration ` +
                `(${leftDeclCount} → ${rightReturnCount} components)`
            );
        }
        // Warn when the left-hand side has more declarations.
        else if (leftDeclCount > rightReturnCount) {
            console.warn(
                `TupleAssignmentUpgrader: Warning - Declaration has more variables (${leftDeclCount}) ` +
                `than right side returns (${rightReturnCount}). This may cause compilation errors.`
            );
        }
    }

    /**
        * Replace literal components in the left-hand tuple with null empty slots.
     * 
        * Solidity 0.5 does not allow literals such as 0 in left-hand tuples.
     * (x, 0) = func() → (x, ) = func()
     */
    private replaceLiteralLvalues(tuple: TupleExpression): void {
        const components = tuple.vOriginalComponents;
        for (let i = 0; i < components.length; i++) {
            if (components[i] instanceof Literal) {
                console.log(
                    `TupleAssignmentUpgrader: Replaced literal lvalue at position ${i} with empty slot`
                );
                components[i] = null;
            }
        }
    }

    /**
     * Get the number of values returned by an expression.
     */
    private getReturnCount(expr: Expression): number {
        // Parse the return count from typeString.
        const typeString = expr.typeString;
        
        if (!typeString) {
            return 0;
        }

        return countReturnValues(typeString);
    }

    /**
        * Check whether any modifications were made.
     */
    hasModifications(): boolean {
        return this.modifiedAssignments.size > 0;
    }

    /**
        * Get the list of modified assignment IDs.
     */
    getModifiedAssignmentIds(): number[] {
        return Array.from(this.modifiedAssignments);
    }

    /**
     * Reset internal state.
     */
    reset(): void {
        this.modifiedAssignments.clear();
    }
}

// Export utility functions.
export { countReturnValues, extractTupleTypes };
