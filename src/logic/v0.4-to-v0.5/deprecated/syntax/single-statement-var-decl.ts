/**
 * SingleStatementVarDeclUpgrader - wrap single-statement variable declarations in if/while/for bodies with a block
 * 
 * Solidity 0.5 disallows variable declarations as a single statement in a
 * non-block if/while/for body. This upgrader wraps such statements in `{}`.
 * 
 * Breaking change excerpt:
 *   Variable declarations as a single statement in non-block if/while/for bodies are no longer allowed.
 * 
 * Before:
 *   if (condition) uint x = 1;
 *   while (condition) uint y = 2;
 *   for (uint i = 0; i < 10; i++) uint z = 3;
 * 
 * After:
 *   if (condition) { uint x = 1; }
 *   while (condition) { uint y = 2; }
 *   for (uint i = 0; i < 10; i++) { uint z = 3; }
 * 
 * Targets:
 * - IfStatement.vTrueBody and vFalseBody
 * - WhileStatement.vBody
 * - ForStatement.vBody
 * - DoWhileStatement.vBody
 * 
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    IfStatement,
    WhileStatement,
    ForStatement,
    DoWhileStatement,
    Block,
    Statement,
    VariableDeclarationStatement
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

export class SingleStatementVarDeclUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'SingleStatementVarDeclUpgrader';
    readonly description = 'Wrap single-statement variable declarations inside if/while/for bodies in a block';

    private nextIdCounter: number = 0;

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(node: SourceUnit, context: ASTContext): void {
        this.nextIdCounter = context.lastId + 1;
        
        // Process all contracts.
        for (const contract of node.vContracts) {
            this.processContract(contract);
        }
    }

    /**
     * Process all functions in a contract.
     */
    private processContract(contract: ContractDefinition): void {
        for (const func of contract.vFunctions) {
            if (func.vBody) {
                this.processBlock(func.vBody);
            }
        }
    }

    /**
     * Process all statements inside a block.
     */
    private processBlock(block: Block): void {
        for (const statement of block.vStatements) {
            this.processStatement(statement);
        }
    }

    /**
     * Process a statement recursively.
     */
    private processStatement(statement: Statement): void {
        if (statement instanceof IfStatement) {
            this.processIfStatement(statement);
        } else if (statement instanceof WhileStatement) {
            this.processWhileStatement(statement);
        } else if (statement instanceof ForStatement) {
            this.processForStatement(statement);
        } else if (statement instanceof DoWhileStatement) {
            this.processDoWhileStatement(statement);
        } else if (statement instanceof Block) {
            this.processBlock(statement);
        }
    }

    /**
     * Process an IfStatement.
     */
    private processIfStatement(ifStmt: IfStatement): void {
        // Process vTrueBody.
        if (this.needsBlockWrapper(ifStmt.vTrueBody)) {
            const wrappedBody = this.wrapInBlock(ifStmt.vTrueBody);
            (ifStmt as any).vTrueBody = wrappedBody;
        } else {
            this.processStatement(ifStmt.vTrueBody);
        }

        // Process vFalseBody when it exists.
        if (ifStmt.vFalseBody) {
            if (this.needsBlockWrapper(ifStmt.vFalseBody)) {
                const wrappedBody = this.wrapInBlock(ifStmt.vFalseBody);
                (ifStmt as any).vFalseBody = wrappedBody;
            } else {
                this.processStatement(ifStmt.vFalseBody);
            }
        }
    }

    /**
     * Process a WhileStatement.
     */
    private processWhileStatement(whileStmt: WhileStatement): void {
        if (this.needsBlockWrapper(whileStmt.vBody)) {
            const wrappedBody = this.wrapInBlock(whileStmt.vBody);
            (whileStmt as any).vBody = wrappedBody;
        } else {
            this.processStatement(whileStmt.vBody);
        }
    }

    /**
     * Process a ForStatement.
     */
    private processForStatement(forStmt: ForStatement): void {
        if (this.needsBlockWrapper(forStmt.vBody)) {
            const wrappedBody = this.wrapInBlock(forStmt.vBody);
            (forStmt as any).vBody = wrappedBody;
        } else {
            this.processStatement(forStmt.vBody);
        }
    }

    /**
     * Process a DoWhileStatement.
     */
    private processDoWhileStatement(doWhileStmt: DoWhileStatement): void {
        if (this.needsBlockWrapper(doWhileStmt.vBody)) {
            const wrappedBody = this.wrapInBlock(doWhileStmt.vBody);
            (doWhileStmt as any).vBody = wrappedBody;
        } else {
            this.processStatement(doWhileStmt.vBody);
        }
    }

    /**
     * Check whether the statement must be wrapped in a block.
     * - It is not already a Block
     * - It is a VariableDeclarationStatement
     */
    private needsBlockWrapper(statement: Statement): boolean {
        // No wrapper is needed if it is already a block.
        if (statement instanceof Block) {
            return false;
        }

        // VariableDeclarationStatement must be wrapped.
        if (statement instanceof VariableDeclarationStatement) {
            return true;
        }

        return false;
    }

    /**
     * Wrap the statement in a block.
     */
    private wrapInBlock(statement: Statement): Block {
        const newBlock = new Block(
            this.nextIdCounter++,
            statement.src,
            [statement]
        );
        return newBlock;
    }
}
