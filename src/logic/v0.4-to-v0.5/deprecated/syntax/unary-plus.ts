/**
 * UnaryPlusUpgrader - remove the unary + operator
 * 
 * Solidity 0.5 removed the unary `+` operator. Since it has no semantic
 * effect, this upgrader simply removes it.
 * 
 * Breaking change excerpt:
 *   The unary `+` operator is no longer allowed.
 * 
 * Before:
 *   uint x = +5;
 *   int y = +a;
 *   int z = +(a + b);
 * 
 * After:
 *   uint x = 5;
 *   int y = a;
 *   int z = (a + b);
 * 
 * @see https://docs.soliditylang.org/en/v0.8.0/050-breaking-changes.html
 */

import {
    ASTNode,
    SourceUnit,
    UnaryOperation,
    ContractDefinition,
    FunctionDefinition,
    VariableDeclaration,
    Expression,
    Block,
    IfStatement,
    ForStatement,
    WhileStatement,
    DoWhileStatement,
    ExpressionStatement,
    Return,
    VariableDeclarationStatement,
    TupleExpression,
    BinaryOperation,
    FunctionCall,
    IndexAccess,
    MemberAccess,
    Conditional,
    Assignment
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Upgrader that removes unary plus operators.
 */
export class UnaryPlusUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'UnaryPlusUpgrader';
    readonly description = 'Remove the unary + operator (removed in 0.5)';

    /**
     * Check whether the node type is supported.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    /**
     * Process the full SourceUnit.
     */
    process(node: SourceUnit): void {
        // Process all contract definitions.
        for (const child of node.children) {
            if (child instanceof ContractDefinition) {
                this.processContract(child);
            }
        }
    }

    /**
     * Process definitions inside a contract.
     */
    private processContract(contract: ContractDefinition): void {
        for (const child of contract.children) {
            if (child instanceof FunctionDefinition) {
                this.processFunction(child);
            } else if (child instanceof VariableDeclaration) {
                this.processVariableDeclaration(child);
            }
        }
    }

    /**
     * Process a function definition.
     */
    private processFunction(func: FunctionDefinition): void {
        // Process parameter default values as a safeguard, even though Solidity normally does not use them.
        for (const param of func.vParameters.vParameters) {
            if (param.vValue) {
                this.processExpression(param.vValue, param, 'vValue');
            }
        }

        // Process the function body.
        if (func.vBody) {
            this.processBlock(func.vBody);
        }
    }

    /**
     * Process state variable initializers.
     */
    private processVariableDeclaration(varDecl: VariableDeclaration): void {
        if (varDecl.vValue) {
            this.processExpression(varDecl.vValue, varDecl, 'vValue');
        }
    }

    /**
     * Process a block.
     */
    private processBlock(block: Block): void {
        for (const statement of block.vStatements) {
            this.processStatement(statement);
        }
    }

    /**
     * Process a statement.
     */
    private processStatement(statement: ASTNode): void {
        if (statement instanceof Block) {
            this.processBlock(statement);
        } else if (statement instanceof IfStatement) {
            this.processExpression(statement.vCondition, statement, 'vCondition');
            this.processStatement(statement.vTrueBody);
            if (statement.vFalseBody) {
                this.processStatement(statement.vFalseBody);
            }
        } else if (statement instanceof ForStatement) {
            if (statement.vInitializationExpression) {
                this.processStatement(statement.vInitializationExpression);
            }
            if (statement.vCondition) {
                this.processExpression(statement.vCondition, statement, 'vCondition');
            }
            if (statement.vLoopExpression) {
                this.processStatement(statement.vLoopExpression);
            }
            this.processStatement(statement.vBody);
        } else if (statement instanceof WhileStatement) {
            this.processExpression(statement.vCondition, statement, 'vCondition');
            this.processStatement(statement.vBody);
        } else if (statement instanceof DoWhileStatement) {
            this.processStatement(statement.vBody);
            this.processExpression(statement.vCondition, statement, 'vCondition');
        } else if (statement instanceof ExpressionStatement) {
            this.processExpression(statement.vExpression, statement, 'vExpression');
        } else if (statement instanceof Return) {
            if (statement.vExpression) {
                this.processExpression(statement.vExpression, statement, 'vExpression');
            }
        } else if (statement instanceof VariableDeclarationStatement) {
            if (statement.vInitialValue) {
                this.processExpression(statement.vInitialValue, statement, 'vInitialValue');
            }
        }
    }

    /**
     * Process an expression and remove unary plus where necessary.
     */
    private processExpression(expr: Expression, parent: ASTNode, propertyName: string): void {
        // Check for the unary plus operator.
        if (this.isUnaryPlus(expr)) {
            const unaryOp = expr as UnaryOperation;
            // Replace the unary operation with its inner expression.
            this.replaceNode(parent, propertyName, unaryOp.vSubExpression);
            // Keep processing the inner expression recursively.
            this.processExpression(unaryOp.vSubExpression, parent, propertyName);
            return;
        }

        // Continue recursively.
        this.processExpressionRecursive(expr);
    }

    /**
     * Recursively process an expression tree.
     */
    private processExpressionRecursive(expr: Expression): void {
        if (expr instanceof UnaryOperation) {
            this.processExpression(expr.vSubExpression, expr, 'vSubExpression');
        } else if (expr instanceof BinaryOperation) {
            this.processExpression(expr.vLeftExpression, expr, 'vLeftExpression');
            this.processExpression(expr.vRightExpression, expr, 'vRightExpression');
        } else if (expr instanceof FunctionCall) {
            // Process function call arguments.
            for (let i = 0; i < expr.vArguments.length; i++) {
                const arg = expr.vArguments[i];
                if (this.isUnaryPlus(arg)) {
                    const unaryOp = arg as UnaryOperation;
                    // vArguments is an array, so replace the element directly.
                    this.replaceArrayElement(expr, 'vArguments', i, unaryOp.vSubExpression);
                    this.processExpressionRecursive(unaryOp.vSubExpression);
                } else {
                    this.processExpressionRecursive(arg);
                }
            }
        } else if (expr instanceof IndexAccess) {
            if (expr.vBaseExpression) {
                this.processExpression(expr.vBaseExpression, expr, 'vBaseExpression');
            }
            if (expr.vIndexExpression) {
                this.processExpression(expr.vIndexExpression, expr, 'vIndexExpression');
            }
        } else if (expr instanceof MemberAccess) {
            this.processExpression(expr.vExpression, expr, 'vExpression');
        } else if (expr instanceof TupleExpression) {
            for (let i = 0; i < expr.vOriginalComponents.length; i++) {
                const comp = expr.vOriginalComponents[i];
                if (comp) {
                    if (this.isUnaryPlus(comp)) {
                        const unaryOp = comp as UnaryOperation;
                        this.replaceArrayElement(expr, 'vOriginalComponents', i, unaryOp.vSubExpression);
                        this.processExpressionRecursive(unaryOp.vSubExpression);
                    } else {
                        this.processExpressionRecursive(comp);
                    }
                }
            }
        } else if (expr instanceof Conditional) {
            this.processExpression(expr.vCondition, expr, 'vCondition');
            this.processExpression(expr.vTrueExpression, expr, 'vTrueExpression');
            this.processExpression(expr.vFalseExpression, expr, 'vFalseExpression');
        } else if (expr instanceof Assignment) {
            this.processExpression(expr.vLeftHandSide, expr, 'vLeftHandSide');
            this.processExpression(expr.vRightHandSide, expr, 'vRightHandSide');
        }
    }

    /**
     * Check whether the expression is a unary plus operator.
     */
    private isUnaryPlus(expr: Expression): boolean {
        return expr instanceof UnaryOperation && 
               expr.operator === '+' && 
               expr.prefix === true;
    }

    /**
     * Replace a node property.
     */
    private replaceNode(parent: ASTNode, propertyName: string, newNode: ASTNode): void {
        (parent as any)[propertyName] = newNode;
    }

    /**
     * Replace an element inside an array-valued property.
     */
    private replaceArrayElement(parent: ASTNode, propertyName: string, index: number, newNode: ASTNode): void {
        const array = (parent as any)[propertyName];
        if (Array.isArray(array)) {
            array[index] = newNode;
        }
    }
}

export default UnaryPlusUpgrader;
