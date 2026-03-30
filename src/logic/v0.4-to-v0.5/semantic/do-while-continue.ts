/**
 * DoWhileContinueUpgrader - handles the changed behavior of continue inside do...while loops
 *
 * In Solidity 0.5, a continue statement inside a do...while loop jumps to the loop condition.
 * In 0.4.x, it jumped back to the beginning of the loop body.
 *
 * Breaking change excerpt:
 *   Continue statements in do...while loops now jump to the condition, which is the
 *   usual behavior in such cases. Previously they jumped back to the loop body.
 *   Therefore, the loop now exits if the condition is false.
 *
 * To preserve the old behavior, this upgrader rewrites do...while loops containing
 * continue into while(true) + a trailing condition check + break.
 *
 * Before:
 *   uint i = 0;
 *   do {
 *       i++;
 *       if (i == 5) continue;
 *       // other logic...
 *   } while (i < 10);
 *
 * After:
 *   uint i = 0;
 *   while (true) {
 *       i++;
 *       if (i == 5) continue;
 *       // other logic...
 *       if (!(i < 10)) {
 *           break;
 *       }
 *   }
 *
 * @see https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 */

import {
    ASTContext,
    ASTNode,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition,
    DoWhileStatement,
    WhileStatement,
    Block,
    Statement,
    Continue,
    Break,
    IfStatement,
    UnaryOperation,
    Literal,
    LiteralKind,
    Expression,
    ForStatement,
    FunctionCall
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class DoWhileContinueUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'DoWhileContinueUpgrader';
    readonly description = 'Handle changed continue behavior in do...while by converting to while(true)';

    private nextIdCounter: number = 0;
    private context: ASTContext | null = null;

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(node: SourceUnit, context: ASTContext): void {
        this.nextIdCounter = context.lastId + 1;
        this.context = context;
        
        // Process all contracts.
        for (const contract of node.vContracts) {
            this.processContract(contract);
        }
        
        // Process free functions as well.
        for (const func of node.vFunctions) {
            if (func.vBody) {
                this.processBlock(func.vBody);
            }
        }
    }

    private getNextId(): number {
        return this.nextIdCounter++;
    }

    /**
     * Process every function inside a contract.
     */
    private processContract(contract: ContractDefinition): void {
        for (const func of contract.vFunctions) {
            if (func.vBody) {
                this.processBlock(func.vBody);
            }
        }
        
        // Process modifiers as well.
        for (const modifier of contract.vModifiers) {
            if (modifier.vBody) {
                this.processBlock(modifier.vBody);
            }
        }
    }

    /**
     * Process every statement inside a block.
     */
    private processBlock(block: Block): void {
        const statements = block.vStatements;
        
        for (let i = 0; i < statements.length; i++) {
            const statement = statements[i];
            
            if (statement instanceof DoWhileStatement) {
                // Process do...while loops.
                if (this.containsContinue(statement.vBody)) {
                    // Rewrite only when the body contains continue.
                    const whileStatement = this.convertDoWhileToWhileTrue(statement);
                    if (whileStatement) {
                        // Replace the original statement.
                        this.replaceStatement(block, i, whileStatement);
                    }
                } else {
                    // Otherwise, only recurse into the body.
                    if (statement.vBody instanceof Block) {
                        this.processBlock(statement.vBody);
                    }
                }
            } else if (statement instanceof WhileStatement) {
                if (statement.vBody instanceof Block) {
                    this.processBlock(statement.vBody);
                }
            } else if (statement instanceof ForStatement) {
                if (statement.vBody instanceof Block) {
                    this.processBlock(statement.vBody);
                }
            } else if (statement instanceof IfStatement) {
                if (statement.vTrueBody instanceof Block) {
                    this.processBlock(statement.vTrueBody);
                }
                if (statement.vFalseBody instanceof Block) {
                    this.processBlock(statement.vFalseBody);
                }
            } else if (statement instanceof Block) {
                this.processBlock(statement);
            }
        }
    }

    /**
     * Check whether a statement or block contains a continue statement,
     * excluding continues inside nested loops.
     */
    private containsContinue(statement: Statement): boolean {
        if (statement instanceof Continue) {
            return true;
        }
        
        if (statement instanceof Block) {
            for (const stmt of statement.vStatements) {
                if (this.containsContinueInStatement(stmt)) {
                    return true;
                }
            }
        }
        
        return false;
    }

    /**
     * Check whether a statement contains continue, excluding nested loops.
     */
    private containsContinueInStatement(statement: Statement): boolean {
        if (statement instanceof Continue) {
            return true;
        }
        
        // Ignore continue statements inside nested loops.
        if (statement instanceof DoWhileStatement ||
            statement instanceof WhileStatement ||
            statement instanceof ForStatement) {
            return false;
        }
        
        if (statement instanceof Block) {
            for (const stmt of statement.vStatements) {
                if (this.containsContinueInStatement(stmt)) {
                    return true;
                }
            }
        }
        
        if (statement instanceof IfStatement) {
            if (statement.vTrueBody && this.containsContinueInStatement(statement.vTrueBody)) {
                return true;
            }
            if (statement.vFalseBody && this.containsContinueInStatement(statement.vFalseBody)) {
                return true;
            }
        }
        
        return false;
    }

    /**
     * Convert do...while to while(true).
     */
    private convertDoWhileToWhileTrue(doWhile: DoWhileStatement): WhileStatement | null {
        if (!this.context) return null;
        
        const condition = doWhile.vCondition;
        const body = doWhile.vBody;
        
        // Condition for while(true): Literal(true).
        // Constructor: (id, src, typeString, typeIdentifier, kind, hexValue, value, subdenomination?, raw?)
        const trueLiteral = new Literal(
            this.getNextId(),
            doWhile.src,
            'bool',
            't_bool',
            LiteralKind.Bool,
            '01', // hexValue for 'true'
            'true'
        );
        trueLiteral.context = this.context;
        
        // Negate the original condition: !(condition).
        // Constructor: (id, src, typeString, typeIdentifier, prefix, operator, subExpression, userFunction?, raw?)
        const negatedCondition = new UnaryOperation(
            this.getNextId(),
            doWhile.src,
            'bool',
            't_bool',
            true,  // prefix
            '!',
            condition
        );
        negatedCondition.context = this.context;
        
        // break statement.
        const breakStatement = new Break(
            this.getNextId(),
            doWhile.src
        );
        breakStatement.context = this.context;
        
        // Block containing the break.
        const breakBlock = new Block(
            this.getNextId(),
            doWhile.src,
            [breakStatement]
        );
        breakBlock.context = this.context;
        
        // if (!(condition)) { break; }
        const ifBreak = new IfStatement(
            this.getNextId(),
            doWhile.src,
            negatedCondition,
            breakBlock,
            undefined
        );
        ifBreak.context = this.context;
        
        // Build the new loop body.
        let newStatements: Statement[];
        if (body instanceof Block) {
            // Copy the original body statements and append the trailing if-break.
            newStatements = [...body.vStatements, ifBreak];
        } else {
            // Single-statement body.
            newStatements = [body, ifBreak];
        }
        
        const newBody = new Block(
            this.getNextId(),
            doWhile.src,
            newStatements
        );
        newBody.context = this.context;
        
        // Update parent references.
        for (const stmt of newStatements) {
            (stmt as any).parent = newBody;
        }
        
        // Create the while(true) statement.
        const whileStatement = new WhileStatement(
            this.getNextId(),
            doWhile.src,
            trueLiteral,
            newBody
        );
        whileStatement.context = this.context;
        
        // Update parent references.
        (trueLiteral as any).parent = whileStatement;
        (newBody as any).parent = whileStatement;
        (negatedCondition as any).parent = ifBreak;
        (breakBlock as any).parent = ifBreak;
        (breakStatement as any).parent = breakBlock;
        (ifBreak as any).parent = newBody;
        
        // Process nested loops inside the transformed body as well.
        this.processBlock(newBody);
        
        return whileStatement;
    }

    /**
     * Replace a statement inside a block.
     */
    private replaceStatement(block: Block, index: number, newStatement: Statement): void {
        const statements = block.vStatements as Statement[];
        statements[index] = newStatement;
        (newStatement as any).parent = block;
    }
}
