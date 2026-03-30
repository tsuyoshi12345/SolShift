/**
 * Upgrader that converts arithmetic expressions to booleans explicitly.
 *
 * Since Solidity 0.5, arithmetic results can no longer be used directly in
 * boolean contexts. This upgrader rewrites them as explicit `!= 0` checks.
 *
 * Examples:
 *   if (a - b) { ... }           -> if ((a - b) != 0) { ... }
 *   require(balance);            -> require(balance != 0);
 *   while (count) { ... }        -> while (count != 0) { ... }
 *   for (; i; ...) { ... }       -> for (; i != 0; ...) { ... }
 *   bool x = a + b;              -> bool x = (a + b) != 0;
 *
 * Handled patterns:
 *   - Conditions in if/while/for statements
 *   - The first argument of require/assert
 *   - The condition of ternary expressions
 *   - Assignments to bool variables
 *   - Operands of logical operators (&&, ||, !)
 *
 * Reference: https://docs.soliditylang.org/en/v0.5.0/050-breaking-changes.html
 *            "Explicit conversions between bytesX and uintY of different size 
 *             are now disallowed..."
 *            "Arithmetic operations are not allowed on booleans."
 */
import {
    ASTContext,
    ASTNode,
    BinaryOperation,
    UnaryOperation,
    Conditional,
    FunctionCall,
    Identifier,
    MemberAccess,
    IndexAccess,
    Literal,
    LiteralKind,
    IfStatement,
    WhileStatement,
    ForStatement,
    Expression,
    VariableDeclarationStatement,
    Assignment
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../../base';

/**
 * Check whether a type is numeric.
 */
function isNumericType(typeString: string | undefined): boolean {
    if (!typeString) return false;
    
    // Built-in numeric types.
    if (typeString.startsWith('uint') || typeString.startsWith('int')) {
        return true;
    }
    
    // int_const and rational_const are numeric as well.
    if (typeString.includes('int_const') || typeString.includes('rational_const')) {
        return true;
    }
    
    return false;
}

/**
 * Check whether a type is boolean.
 */
function isBooleanType(typeString: string | undefined): boolean {
    if (!typeString) return false;
    return typeString === 'bool';
}

/**
 * Check whether an operator is a comparison operator.
 */
function isComparisonOperator(operator: string): boolean {
    return ['==', '!=', '<', '>', '<=', '>='].includes(operator);
}

/**
 * Check whether an operator is a logical operator.
 */
function isLogicalOperator(operator: string): boolean {
    return ['&&', '||'].includes(operator);
}

export class ArithmeticToBoolUpgrader extends BaseASTUpgrader<ASTNode> {
    readonly name = 'ArithmeticToBoolUpgrader';
    readonly description = 'Convert arithmetic expressions in boolean context to explicit comparison (a - b → (a - b) != 0)';

    // Track nodes that have already been processed.
    private processedNodes: Set<number> = new Set();

    isSupportedNode(node: ASTNode): node is ASTNode {
        // Target nodes that may contain boolean conditions.
        return (
            node instanceof IfStatement ||
            node instanceof WhileStatement ||
            node instanceof ForStatement ||
            node instanceof FunctionCall ||
            node instanceof Conditional ||
            node instanceof VariableDeclarationStatement ||
            node instanceof Assignment ||
            node instanceof BinaryOperation ||
            node instanceof UnaryOperation
        );
    }

    process(node: ASTNode, context: ASTContext): void {
        // Skip nodes that have already been handled.
        if (this.processedNodes.has(node.id)) {
            return;
        }

        if (node instanceof IfStatement) {
            this.processCondition(node, 'vCondition', context);
        } else if (node instanceof WhileStatement) {
            this.processCondition(node, 'vCondition', context);
        } else if (node instanceof ForStatement) {
            this.processCondition(node, 'vCondition', context);
        } else if (node instanceof FunctionCall) {
            this.processRequireAssert(node, context);
        } else if (node instanceof Conditional) {
            this.processConditional(node, context);
        } else if (node instanceof VariableDeclarationStatement) {
            this.processBoolAssignment(node, context);
        } else if (node instanceof Assignment) {
            this.processAssignment(node, context);
        } else if (node instanceof BinaryOperation) {
            this.processLogicalOperation(node, context);
        } else if (node instanceof UnaryOperation) {
            this.processUnaryNot(node, context);
        }
    }

    /**
     * Process a condition expression.
     */
    private processCondition(
        node: IfStatement | WhileStatement | ForStatement,
        conditionProp: 'vCondition',
        context: ASTContext
    ): void {
        const condition = node[conditionProp];
        if (!condition) return;

        if (this.needsConversion(condition)) {
            this.convertToComparison(node, conditionProp, condition, context);
        }
    }

    /**
     * Process the condition passed to require/assert.
     */
    private processRequireAssert(node: FunctionCall, context: ASTContext): void {
        // Read the function name.
        const funcName = this.getFunctionName(node);
        if (funcName !== 'require' && funcName !== 'assert') {
            return;
        }

        // Read the first argument, which is the condition.
        const args = node.vArguments;
        if (args.length === 0) return;

        const condition = args[0];
        if (this.needsConversion(condition)) {
            this.convertArgumentToComparison(node, 0, condition, context);
        }
    }

    /**
     * Process the condition in a ternary expression.
     */
    private processConditional(node: Conditional, context: ASTContext): void {
        const condition = node.vCondition;
        if (this.needsConversion(condition)) {
            this.convertConditionalCondition(node, condition, context);
        }
    }

    /**
     * Process assignments to bool variables.
     */
    private processBoolAssignment(node: VariableDeclarationStatement, context: ASTContext): void {
        const decls = node.vDeclarations;
        const initValue = node.vInitialValue;
        
        if (!initValue || decls.length !== 1) return;
        
        const decl = decls[0];
        if (!decl || !isBooleanType(decl.typeString)) return;

        if (this.needsConversion(initValue)) {
            this.convertInitialValue(node, initValue, context);
        }
    }

    /**
     * Process an assignment expression.
     */
    private processAssignment(node: Assignment, context: ASTContext): void {
        const leftSide = node.vLeftHandSide;
        const rightSide = node.vRightHandSide;

        // Convert numeric expressions assigned to bool destinations.
        if (isBooleanType(leftSide.typeString) && this.needsConversion(rightSide)) {
            this.convertAssignmentValue(node, rightSide, context);
        }
    }

    /**
     * Process operands of logical operators (&&, ||).
     */
    private processLogicalOperation(node: BinaryOperation, context: ASTContext): void {
        if (!isLogicalOperator(node.operator)) return;

        // Check the left operand.
        if (this.needsConversion(node.vLeftExpression)) {
            this.convertBinaryOperand(node, 'vLeftExpression', node.vLeftExpression, context);
        }

        // Check the right operand.
        if (this.needsConversion(node.vRightExpression)) {
            this.convertBinaryOperand(node, 'vRightExpression', node.vRightExpression, context);
        }
    }

    /**
     * Process the operand of unary negation (!).
     */
    private processUnaryNot(node: UnaryOperation, context: ASTContext): void {
        if (node.operator !== '!') return;

        const operand = node.vSubExpression;
        if (this.needsConversion(operand)) {
            this.convertUnaryOperand(node, operand, context);
        }
    }

    /**
     * Check whether an expression must be converted.
     */
    private needsConversion(expr: Expression): boolean {
        // No conversion is needed if the expression is already bool.
        if (isBooleanType(expr.typeString)) {
            return false;
        }

        // Comparison operators already produce bool.
        if (expr instanceof BinaryOperation && isComparisonOperator(expr.operator)) {
            return false;
        }

        // Logical operators already produce bool.
        if (expr instanceof BinaryOperation && isLogicalOperator(expr.operator)) {
            return false;
        }

        // No conversion is needed for unary negation.
        if (expr instanceof UnaryOperation && expr.operator === '!') {
            return false;
        }

        // Numeric types must be converted.
        if (isNumericType(expr.typeString)) {
            return true;
        }

        // Check the type for identifiers.
        if (expr instanceof Identifier) {
            return isNumericType(expr.typeString);
        }

        // Check member access expressions.
        if (expr instanceof MemberAccess) {
            return isNumericType(expr.typeString);
        }

        // Check index access expressions.
        if (expr instanceof IndexAccess) {
            return isNumericType(expr.typeString);
        }

        // Check function calls.
        if (expr instanceof FunctionCall) {
            return isNumericType(expr.typeString);
        }

        return false;
    }

    /**
        * Convert a conditional expression into a comparison.
     */
    private convertToComparison(
        parent: IfStatement | WhileStatement | ForStatement,
        propName: 'vCondition',
        expr: Expression,
        context: ASTContext
    ): void {
        const comparison = this.createNotEqualZero(expr, context);
        if (comparison) {
            (parent as any)[propName] = comparison;
            this.processedNodes.add(parent.id);
            this.logConversion(expr, 'condition');
        }
    }

    /**
        * Convert a function argument into a comparison.
     */
    private convertArgumentToComparison(
        funcCall: FunctionCall,
        argIndex: number,
        expr: Expression,
        context: ASTContext
    ): void {
        const comparison = this.createNotEqualZero(expr, context);
        if (comparison) {
            const args = funcCall.vArguments;
            (args as any)[argIndex] = comparison;
            this.processedNodes.add(funcCall.id);
            this.logConversion(expr, 'require/assert argument');
        }
    }

    /**
        * Convert the condition of a ternary expression.
     */
    private convertConditionalCondition(
        conditional: Conditional,
        expr: Expression,
        context: ASTContext
    ): void {
        const comparison = this.createNotEqualZero(expr, context);
        if (comparison) {
            (conditional as any).vCondition = comparison;
            this.processedNodes.add(conditional.id);
            this.logConversion(expr, 'ternary condition');
        }
    }

    /**
        * Convert an initializer into a comparison.
     */
    private convertInitialValue(
        stmt: VariableDeclarationStatement,
        expr: Expression,
        context: ASTContext
    ): void {
        const comparison = this.createNotEqualZero(expr, context);
        if (comparison) {
            (stmt as any).vInitialValue = comparison;
            this.processedNodes.add(stmt.id);
            this.logConversion(expr, 'bool initialization');
        }
    }

    /**
        * Convert an assignment value into a comparison.
     */
    private convertAssignmentValue(
        assignment: Assignment,
        expr: Expression,
        context: ASTContext
    ): void {
        const comparison = this.createNotEqualZero(expr, context);
        if (comparison) {
            (assignment as any).vRightHandSide = comparison;
            this.processedNodes.add(assignment.id);
            this.logConversion(expr, 'bool assignment');
        }
    }

    /**
        * Convert an operand in a binary operation.
     */
    private convertBinaryOperand(
        binOp: BinaryOperation,
        propName: 'vLeftExpression' | 'vRightExpression',
        expr: Expression,
        context: ASTContext
    ): void {
        const comparison = this.createNotEqualZero(expr, context);
        if (comparison) {
            (binOp as any)[propName] = comparison;
            this.processedNodes.add(binOp.id);
            this.logConversion(expr, `logical ${propName}`);
        }
    }

    /**
        * Convert an operand in a unary operation.
     */
    private convertUnaryOperand(
        unaryOp: UnaryOperation,
        expr: Expression,
        context: ASTContext
    ): void {
        const comparison = this.createNotEqualZero(expr, context);
        if (comparison) {
            (unaryOp as any).vSubExpression = comparison;
            this.processedNodes.add(unaryOp.id);
            this.logConversion(expr, 'unary not operand');
        }
    }

    /**
     * Create a BinaryOperation representing `expr != 0`.
     */
    private createNotEqualZero(expr: Expression, context: ASTContext): BinaryOperation | null {
        try {
            const newId = this.getNextId(context);

            // Create the zero literal.
            // Constructor: (id, src, typeString, typeIdentifier, kind, hexValue, value, subdenomination?, raw?)
            const zeroLiteral = new Literal(
                newId,
                expr.src,
                'int_const 0',
                't_rational_0_by_1', // typeIdentifier
                LiteralKind.Number,
                '30', // hexValue for '0'
                '0'   // value
            );

            // Create the != operation.
            // Constructor: (id, src, typeString, typeIdentifier, operator, leftExpression, rightExpression, userFunction?, raw?)
            const comparison = new BinaryOperation(
                newId + 1,
                expr.src,
                'bool',
                't_bool', // typeIdentifier
                '!=',
                expr,
                zeroLiteral
            );

            return comparison;
        } catch (e) {
            console.warn(`[ArithmeticToBool] Failed to create comparison: ${e}`);
            return null;
        }
    }

    /**
        * Get the function name.
     */
    private getFunctionName(funcCall: FunctionCall): string {
        const expr = funcCall.vExpression;
        
        if (expr instanceof Identifier) {
            return expr.name;
        }
        
        if (expr instanceof MemberAccess) {
            return expr.memberName;
        }
        
        return '';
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
        * Emit a conversion log entry.
     */
    private logConversion(expr: Expression, location: string): void {
        const exprType = expr.typeString || 'unknown';
        console.warn(
            `[ArithmeticToBool] Converted numeric expression (${exprType}) to comparison in ${location}`
        );
    }

    /**
     * Get the set of processed nodes.
     */
    getProcessedNodes(): Set<number> {
        return this.processedNodes;
    }
}
