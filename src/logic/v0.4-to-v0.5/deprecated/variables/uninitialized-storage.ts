/**
 * Uninitialized storage variable upgrader
 *
 * Since Solidity 0.5, uninitialized storage variables are disallowed.
 * When a local variable uses `storage`, it must be initialized from an existing state variable.
 *
 * Breaking change excerpt:
 *   Uninitialized storage variables are now disallowed.
 *
 * Transformation rules:
 * - If a later assignment exists, merge the declaration and assignment into an initialized declaration and keep `storage`
 * - If the assignment appears inside control flow (`for`/`if`/`while`), copy the RHS into the declaration initializer and keep `storage`
 *   The nested assignment is not removed because it may still be needed on each loop iteration
 * - If the goal is only to create a new variable, switch to `memory`
 * - If the goal is to create an alias/reference to an existing variable, keep `storage` and bind it with `= existingVariable`
 *
 * Priority:
 *   1. Merge with the next assignment in the same block and keep `storage` (remove the assignment)
 *   2. Reuse an assignment found in nested control flow and keep `storage` (leave the assignment in place)
 *   3. If nothing is found, change to `memory` as a fallback
 *
 * Transformation example (same block):
 *   Juror storage juror;          -> Juror storage juror = jurors[msg.sender];
 *   juror = jurors[msg.sender];      (this assignment is removed)
 *
 * Transformation example (nested assignment):
 *   Juror storage juror;          -> Juror storage juror = jurors[vote.account];
 *   for (...) {                      for (...) {
 *     juror = jurors[vote.account];    juror = jurors[vote.account]; (kept)
 *   }                                }
 *
 *   MyStruct storage s;           -> MyStruct memory s;        (when no assignment is found)
 *   uint[] storage arr;           -> uint[] memory arr;        (when no assignment is found)
 *   mapping(...) storage m;       -> (cannot convert: mappings cannot be placed in memory, emit a warning)
 *
 * Preserved example (already initialized):
 *   MyStruct storage s = myStruct;   -> MyStruct storage s = myStruct;
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *       "Uninitialized storage variables are now disallowed"
 */
import {
    ASTContext,
    ASTNode,
    VariableDeclaration,
    VariableDeclarationStatement,
    DataLocation,
    FunctionDefinition,
    Block,
    ExpressionStatement,
    Assignment,
    Identifier,
    Expression,
    ForStatement,
    IfStatement,
    WhileStatement,
    DoWhileStatement,
    Statement
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Check whether a type can be placed in memory.
 * @param typeString - Type string.
 * @returns True when the type can live in memory.
 */
function canBeInMemory(typeString: string): boolean {
    if (!typeString) {
        return true; // Default to true when the type is unknown.
    }

    // Mappings cannot be placed in memory.
    if (typeString.includes('mapping(')) {
        return false;
    }

    // Value types are fine by default.
    // Structs, arrays, strings, and bytes can also be placed in memory.
    return true;
}

/**
 * Check whether a variable is local to a function.
 * @param varDecl - Variable declaration.
 * @returns True when the variable is local.
 */
function isLocalVariable(varDecl: VariableDeclaration): boolean {
    // Use the stateVariable flag.
    return !varDecl.stateVariable;
}

/**
 * Walk parent nodes to check whether the node is inside a function definition.
 * @param node - Node to inspect.
 * @returns True when the node is inside a function definition.
 */
function isInsideFunction(node: ASTNode): boolean {
    let current: ASTNode | undefined = node;
    while (current) {
        if (current instanceof FunctionDefinition) {
            return true;
        }
        current = current.parent;
    }
    return false;
}

/**
 * Information about an assignment statement.
 */
interface AssignmentInfo {
    /** ExpressionStatement that contains the assignment. */
    stmt: ExpressionStatement;
    /** Right-hand side expression of the assignment. */
    rhs: Expression;
    /** Index within the enclosing block. */
    index: number;
    /** Whether the assignment appears inside nested control flow. */
    nested: boolean;
}

export class UninitializedStorageUpgrader extends BaseASTUpgrader<VariableDeclarationStatement> {
    readonly name = 'UninitializedStorageUpgrader';
    readonly description = 'Convert uninitialized storage variables to memory';

    // Track modified variables.
    private modifiedVariables: Set<number> = new Set();
    // Variables that produced warnings, such as mappings.
    private warningVariables: Map<number, string> = new Map();
    // Node IDs for assignment statements that should be removed after merging.
    private statementsToRemove: Set<number> = new Set();

    /**
     * Support VariableDeclarationStatement nodes.
     */
    isSupportedNode(node: ASTNode): node is VariableDeclarationStatement {
        return node instanceof VariableDeclarationStatement;
    }

    /**
     * Process uninitialized storage variables.
     * 1. Merge with a later assignment while keeping `storage`
     * 2. If that is not possible, change the declaration to `memory`
     */
    process(node: VariableDeclarationStatement, context: ASTContext): void {
        // Skip declarations that already have an initializer.
        if (node.vInitialValue) {
            return;
        }

        // Skip statements that were already marked for removal by an earlier merge.
        if (this.statementsToRemove.has(node.id)) {
            return;
        }

        // Skip nodes that are not inside a function.
        if (!isInsideFunction(node)) {
            return;
        }

        // Check each declared variable.
        for (const decl of node.vDeclarations) {
            if (!decl) continue;

            // Only declarations with storage location are relevant.
            if (decl.storageLocation !== DataLocation.Storage) {
                continue;
            }

            // Only local variables are relevant.
            if (!isLocalVariable(decl)) {
                continue;
            }

            // Strategy 1: find a later assignment and merge it.
            const assignmentInfo = this.findFirstAssignment(node, decl);
            if (assignmentInfo) {
                this.mergeAssignmentIntoDeclaration(node, decl, assignmentInfo, context);
                continue;
            }

            // Strategy 2: no assignment found, so switch to memory as a fallback.
            // Mappings cannot be placed in memory, so emit a warning instead.
            if (!canBeInMemory(decl.typeString)) {
                this.warningVariables.set(decl.id, decl.name);
                console.warn(
                    `UninitializedStorageUpgrader: Warning - Variable '${decl.name}' ` +
                    `(${decl.typeString}) cannot be converted to memory. ` +
                    `Manual intervention required: either initialize with existing storage variable ` +
                    `or restructure the code.`
                );
                continue;
            }

            // Change storage -> memory.
            decl.storageLocation = DataLocation.Memory;
            this.modifiedVariables.add(decl.id);

            console.log(
                `UninitializedStorageUpgrader: Changed '${decl.name}' from storage to memory ` +
                `(uninitialized storage variable)`
            );
        }
    }

    /**
     * Find the first assignment that appears after the declaration, searching both
     * the same block and nested control-flow statements.
     *
     * Search rules:
     * - Walk statements in order after the declaration
     * - Return an ExpressionStatement whose Assignment left-hand side references the target variable
     * - Stop if the target variable is read before it is assigned
     *   (that may mean an initial value is semantically required)
     * - Also recurse into the bodies of ForStatement / IfStatement / WhileStatement / DoWhileStatement
     *   and mark the result with nested=true when found there
     */
    private findFirstAssignment(
        declStmt: VariableDeclarationStatement,
        decl: VariableDeclaration
    ): AssignmentInfo | null {
        const parent = declStmt.parent;
        if (!(parent instanceof Block)) return null;

        const stmts = parent.vStatements;
        const declIndex = stmts.indexOf(declStmt);
        if (declIndex === -1) return null;

        // Scan statements that appear after the declaration.
        for (let i = declIndex + 1; i < stmts.length; i++) {
            const stmt = stmts[i];

            // Check assignments inside ExpressionStatement nodes in the same block.
            if (stmt instanceof ExpressionStatement) {
                const expr = stmt.vExpression;
                if (expr instanceof Assignment && expr.operator === '=') {
                    const lhs = expr.vLeftHandSide;

                    // Check whether the left-hand side references the target variable.
                    if (this.isReferenceToVariable(lhs, decl)) {
                        return {
                            stmt,
                            rhs: expr.vRightHandSide,
                            index: i,
                            nested: false
                        };
                    }
                }

                // If this statement reads the target variable, merging is no longer safe.
                if (this.expressionReferencesVariable(stmt.vExpression, decl)) {
                    return null;
                }
            } else if (stmt instanceof VariableDeclarationStatement) {
                // Another declaration: if its initializer reads the target variable, do not merge.
                if (stmt.vInitialValue && this.expressionReferencesVariable(stmt.vInitialValue, decl)) {
                    return null;
                }
            } else {
                // Recursively search inside control-flow statements such as for/if/while.
                const nestedResult = this.findAssignmentInStatement(stmt, decl);
                if (nestedResult) {
                    return {
                        ...nestedResult,
                        index: i,
                        nested: true
                    };
                }
                // Control flow may read the target variable, but if no assignment is found,
                // keep scanning subsequent statements.
            }
        }

        return null;
    }

    /**
     * Recursively search inside a statement for the first assignment to the target variable.
     */
    private findAssignmentInStatement(
        stmt: ASTNode,
        decl: VariableDeclaration
    ): AssignmentInfo | null {
        if (stmt instanceof Block) {
            return this.findAssignmentInBlock(stmt, decl);
        } else if (stmt instanceof ForStatement) {
            // Search the body of the for statement.
            if (stmt.vBody) {
                const result = this.findAssignmentInStatement(stmt.vBody, decl);
                if (result) return result;
            }
        } else if (stmt instanceof IfStatement) {
            // Search both true and false branches of the if statement.
            if (stmt.vTrueBody) {
                const result = this.findAssignmentInStatement(stmt.vTrueBody, decl);
                if (result) return result;
            }
            if (stmt.vFalseBody) {
                const result = this.findAssignmentInStatement(stmt.vFalseBody, decl);
                if (result) return result;
            }
        } else if (stmt instanceof WhileStatement || stmt instanceof DoWhileStatement) {
            if (stmt.vBody) {
                const result = this.findAssignmentInStatement(stmt.vBody, decl);
                if (result) return result;
            }
        } else if (stmt instanceof ExpressionStatement) {
            const expr = stmt.vExpression;
            if (expr instanceof Assignment && expr.operator === '=') {
                if (this.isReferenceToVariable(expr.vLeftHandSide, decl)) {
                    return {
                        stmt,
                        rhs: expr.vRightHandSide,
                        index: -1,
                        nested: true
                    };
                }
            }
        }
        return null;
    }

    /**
     * Walk the statements in a block and search for an assignment.
     */
    private findAssignmentInBlock(
        block: Block,
        decl: VariableDeclaration
    ): AssignmentInfo | null {
        for (const stmt of block.vStatements) {
            if (stmt instanceof ExpressionStatement) {
                const expr = stmt.vExpression;
                if (expr instanceof Assignment && expr.operator === '=') {
                    if (this.isReferenceToVariable(expr.vLeftHandSide, decl)) {
                        return {
                            stmt,
                            rhs: expr.vRightHandSide,
                            index: -1,
                            nested: true
                        };
                    }
                }
            }
            // Recurse into nested control-flow statements.
            const result = this.findAssignmentInStatement(stmt, decl);
            if (result) return result;
        }
        return null;
    }

    /**
     * Check whether an expression references the target variable.
     */
    private isReferenceToVariable(expr: Expression, decl: VariableDeclaration): boolean {
        if (expr instanceof Identifier) {
            // Match either by referencedDeclaration or by name.
            if (expr.referencedDeclaration === decl.id) {
                return true;
            }
            if (expr.name === decl.name) {
                return true;
            }
        }
        return false;
    }

    /**
     * Recursively check whether an expression contains a reference to the target variable.
     */
    private expressionReferencesVariable(expr: Expression, decl: VariableDeclaration): boolean {
        if (this.isReferenceToVariable(expr, decl)) {
            return true;
        }

        // Recursively inspect child nodes.
        try {
            for (const child of expr.children) {
                if (child instanceof Identifier) {
                    if (child.referencedDeclaration === decl.id || child.name === decl.name) {
                        return true;
                    }
                }
            }
        } catch {
            // Fall back to false if child traversal fails.
        }

        return false;
    }

    /**
     * Merge an assignment into the declaration.
     *
     * Same-block case:
     *   Juror storage juror;              -> Juror storage juror = jurors[msg.sender];
     *   juror = jurors[msg.sender];       -> (removed)
     *
     * Nested case (inside for/if/while):
     *   Juror storage juror;              -> Juror storage juror = jurors[vote.account];
     *   for (...) {                         for (...) {
     *     juror = jurors[vote.account];       juror = jurors[vote.account]; (kept)
     *   }                                  }
     */
    private mergeAssignmentIntoDeclaration(
        declStmt: VariableDeclarationStatement,
        decl: VariableDeclaration,
        assignmentInfo: AssignmentInfo,
        context: ASTContext
    ): void {
        try {
            const rhs = assignmentInfo.rhs;

            // Set the initializer on the declaration statement.
            (declStmt as any).vInitialValue = rhs;
            (rhs as any).parent = declStmt;

            // Remove only same-block assignments. Keep nested assignments in place.
            if (!assignmentInfo.nested) {
                const parent = declStmt.parent;
                if (parent instanceof Block) {
                    try {
                        parent.removeChild(assignmentInfo.stmt);
                    } catch {
                        // If removeChild is unavailable, remove it directly from vStatements.
                        const stmts = parent.vStatements as any;
                        const idx = stmts.indexOf(assignmentInfo.stmt);
                        if (idx !== -1) {
                            stmts.splice(idx, 1);
                        }
                    }
                }
                // Record the statement as removed.
                this.statementsToRemove.add(assignmentInfo.stmt.id);
            }

            this.modifiedVariables.add(decl.id);

            const mergeType = assignmentInfo.nested ? 'initialized from a nested assignment' : 'merged declaration with assignment';
            console.log(
                `[APPLIED] UninitializedStorageUpgrader: '${decl.name}' ${mergeType} ` +
                `(while keeping storage)`
            );
        } catch (e) {
            console.warn(
                `UninitializedStorageUpgrader: Failed to merge assignment for '${decl.name}': ${e}`
            );

            // Fallback: change the declaration to memory.
            if (canBeInMemory(decl.typeString)) {
                decl.storageLocation = DataLocation.Memory;
                this.modifiedVariables.add(decl.id);
                console.log(
                    `UninitializedStorageUpgrader: Fallback - Changed '${decl.name}' from storage to memory`
                );
            }
        }
    }

    /**
     * Check whether any modifications were made.
     */
    hasModifications(): boolean {
        return this.modifiedVariables.size > 0;
    }

    /**
     * Get the list of modified variable IDs.
     */
    getModifiedVariableIds(): number[] {
        return Array.from(this.modifiedVariables);
    }

    /**
     * Get the variables that produced warnings.
     */
    getWarningVariables(): Map<number, string> {
        return new Map(this.warningVariables);
    }

    /**
     * Reset internal state.
     */
    reset(): void {
        this.modifiedVariables.clear();
        this.warningVariables.clear();
        this.statementsToRemove.clear();
    }
}

// Export utility functions.
export { canBeInMemory, isLocalVariable, isInsideFunction };
