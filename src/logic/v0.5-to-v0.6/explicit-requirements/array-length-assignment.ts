/**
 * Array length assignment upgrader
 * 
 * Starting with Solidity 0.6.0, direct assignment to the length of storage
 * arrays is no longer allowed:
 * - array.length++ → array.push()
 * - array.length-- → array.pop()
 * - array.length += 1 → array.push()
 * - array.length -= 1 → array.pop()
 * - array.length = (array.length - 1) → array.pop()
 * - array.length = (array.length + 1) → array.push()
 * - array.length = N → use a while loop with push()/pop()
 * 
 * Reason: to avoid storage collisions caused by oversized storage arrays
 * 
 * Examples:
 *   array.length++;                     → array.push();
 *   array.length--;                     → array.pop();
 *   array.length += 1;                  → array.push();
 *   array.length -= 1;                  → array.pop();
 *   array.length = (array.length - 1);  → array.pop();
 *   array.length = (array.length + 1);  → array.push();
 *   array.length = 0;                   → delete array;
 *   array.length = N;                   → while (array.length != N) {
 *                                            if (array.length > N) { array.pop(); }
 *                                            else { array.push(); }
 *                                          }
 */
import {
    ASTNode,
    ASTContext,
    UnaryOperation,
    Assignment,
    MemberAccess,
    Identifier,
    Literal,
    LiteralKind,
    FunctionCall,
    FunctionCallKind,
    ExpressionStatement,
    WhileStatement,
    IfStatement,
    Block,
    BinaryOperation,
    IndexAccess,
    Expression,
    VariableDeclarationStatement
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';
import { replaceChildInParent } from '../../helpers/payable-wrap';

/**
 * Check whether a node accesses the length of a storage array.
 */
function isArrayLengthAccess(node: ASTNode): node is MemberAccess {
    if (!(node instanceof MemberAccess)) {
        return false;
    }
    
    // Check whether the accessed member is "length".
    if (node.memberName !== 'length') {
        return false;
    }
    
    // Check whether the target type is an array using typeString.
    const exprType = node.vExpression?.typeString || '';
    
    // Storage arrays: "uint256[] storage ref" or "address[] storage"
    // Dynamic arrays: "uint256[]", "address[]"
    // Exclude fixed-size arrays such as "uint256[10]"
    if (exprType.includes('[]') && !exprType.match(/\[\d+\]/)) {
        // Only storage arrays are relevant here.
        // memory/calldata lengths were not assignable even before 0.6.
        // Accept either explicit storage references or state variables.
        if (exprType.includes('storage') || !exprType.includes('memory') && !exprType.includes('calldata')) {
            return true;
        }
    }
    
    return false;
}

/**
 * Get the array expression from array.length.
 */
function getArrayExpression(lengthAccess: MemberAccess): ASTNode | undefined {
    return lengthAccess.vExpression;
}

/**
 * Get a numeric literal value.
 */
function getLiteralValue(node: ASTNode): number | null {
    if (node instanceof Literal && node.kind === 'number') {
        const value = parseInt(node.value, 10);
        return Number.isFinite(value) ? value : null;
    }
    return null;
}

/**
 * Detect the pattern array.length = (array.length - 1).
 * Returns true when the right-hand side is a BinaryOperation whose left operand
 * is the same array length, the operator is -, and the right operand is 1.
 */
function isLengthDecrementPattern(
    leftArrayExpr: ASTNode,
    rightSide: ASTNode
): boolean {
    // Check whether the right-hand side is a BinaryOperation.
    if (!(rightSide instanceof BinaryOperation)) {
        return false;
    }
    
    // Check whether the operator is '-'.
    if (rightSide.operator !== '-') {
        return false;
    }
    
    // Check whether the right operand is 1.
    const rightOperand = rightSide.vRightExpression;
    const rightValue = getLiteralValue(rightOperand);
    if (rightValue !== 1) {
        return false;
    }
    
    // Check whether the left operand is array.length.
    const leftOperand = rightSide.vLeftExpression;
    if (!isArrayLengthAccess(leftOperand)) {
        return false;
    }
    
    // Check whether both sides refer to the same array.
    const leftArrayName = getExpressionSourceName(leftArrayExpr);
    const rightArrayExpr = getArrayExpression(leftOperand as MemberAccess);
    const rightArrayName = rightArrayExpr ? getExpressionSourceName(rightArrayExpr) : '';
    
    return leftArrayName === rightArrayName && leftArrayName !== '';
}

/**
 * Detect the pattern array.length = (array.length + 1).
 */
function isLengthIncrementPattern(
    leftArrayExpr: ASTNode,
    rightSide: ASTNode
): boolean {
    // Check whether the right-hand side is a BinaryOperation.
    if (!(rightSide instanceof BinaryOperation)) {
        return false;
    }
    
    // Check whether the operator is '+'.
    if (rightSide.operator !== '+') {
        return false;
    }
    
    // Check whether the right operand is 1.
    const rightOperand = rightSide.vRightExpression;
    const rightValue = getLiteralValue(rightOperand);
    if (rightValue !== 1) {
        return false;
    }
    
    // Check whether the left operand is array.length.
    const leftOperand = rightSide.vLeftExpression;
    if (!isArrayLengthAccess(leftOperand)) {
        return false;
    }
    
    // Check whether both sides refer to the same array.
    const leftArrayName = getExpressionSourceName(leftArrayExpr);
    const rightArrayExpr = getArrayExpression(leftOperand as MemberAccess);
    const rightArrayName = rightArrayExpr ? getExpressionSourceName(rightArrayExpr) : '';
    
    return leftArrayName === rightArrayName && leftArrayName !== '';
}

/**
 * Get a source-level name from an expression.
 * Returns the identifier name when possible; otherwise returns an empty string.
 */
function getExpressionSourceName(node: ASTNode): string {
    if (node instanceof Identifier) {
        return node.name;
    }
    // For IndexAccess, use the base expression name.
    if (node instanceof IndexAccess) {
        return getExpressionSourceName(node.vBaseExpression);
    }
    // For MemberAccess, use the underlying expression name.
    if (node instanceof MemberAccess) {
        return getExpressionSourceName(node.vExpression);
    }
    return '';
}

export class ArrayLengthAssignmentUpgrader extends BaseASTUpgrader<ASTNode> {
    readonly name = 'ArrayLengthAssignmentUpgrader';
    readonly description = 'Convert array.length++ to array.push() and array.length-- to array.pop()';

    isSupportedNode(node: ASTNode): node is ASTNode {
        // Handle UnaryOperation (++, --) and Assignment (=, +=, -=).
        return node instanceof UnaryOperation || node instanceof Assignment;
    }

    process(node: ASTNode, context: ASTContext): void {
        if (node instanceof UnaryOperation) {
            this.processUnaryOperation(node, context);
        } else if (node instanceof Assignment) {
            this.processAssignment(node, context);
        }
    }

    /**
     * Process unary operations (++, --).
     * array.length++ -> array.push()
     * array.length-- -> array.pop()
     */
    private processUnaryOperation(node: UnaryOperation, context: ASTContext): void {
        const operator = node.operator;
        
        // Only handle ++ and --.
        if (operator !== '++' && operator !== '--') {
            return;
        }
        
        // Check whether the operand is array.length.
        const operand = node.vSubExpression;
        if (!isArrayLengthAccess(operand)) {
            return;
        }
        
        // Get the array expression.
        const arrayExpr = getArrayExpression(operand as MemberAccess);
        if (!arrayExpr) {
            return;
        }

        // Handle value-capture patterns used inside VariableDeclarationStatement.
        // Example: uint _campaignID = campaigns.length++;
        if (node.parent instanceof VariableDeclarationStatement) {
            this.processUnaryWithValueCapture(node, arrayExpr, operator, context);
            return;
        }
        
        // Convert to push() or pop().
        if (operator === '++') {
            this.convertToPush(node, arrayExpr, context);
        } else {
            this.convertToPop(node, arrayExpr, context);
        }
    }

    /**
     * Handle value-capture patterns.
     * uint x = array.length++ -> uint x = array.length; array.push();
     * uint x = array.length-- -> uint x = array.length; array.pop();
     * uint x = ++array.length -> array.push(); uint x = array.length;
     * uint x = --array.length -> array.pop(); uint x = array.length;
     */
    private processUnaryWithValueCapture(
        node: UnaryOperation,
        arrayExpr: ASTNode,
        operator: string,
        context: ASTContext
    ): void {
        try {
            const varDeclStmt = node.parent as VariableDeclarationStatement;
            const parentBlock = varDeclStmt.parent;

            if (!parentBlock || !(parentBlock as any).vStatements) {
                console.warn(`[ArrayLengthAssignment] Value-capture pattern: parent block not found`);
                return;
            }

            const statements: ASTNode[] = (parentBlock as any).vStatements;
            const stmtIndex = statements.indexOf(varDeclStmt);
            if (stmtIndex === -1) {
                console.warn(`[ArrayLengthAssignment] Value-capture pattern: statement not found`);
                return;
            }

            let nextId = (context as any).lastId ? (context as any).lastId + 1 : 100000;
            const getNextId = () => nextId++;
            const src = node.src || '0:0:0';

            // Clone array.length for use as the variable initializer.
            const lengthClone = this.cloneExpression(node.vSubExpression, getNextId, src);

            // Create the ExpressionStatement for push() or pop().
            const isPush = operator === '++';
            const arrayClone = this.cloneExpression(arrayExpr, getNextId, src);
            const methodAccess = new MemberAccess(
                getNextId(),
                src,
                'function ()',
                undefined,
                arrayClone as Expression,
                isPush ? 'push' : 'pop',
                -1
            );
            (context as any).register(methodAccess);
            (arrayClone as any).parent = methodAccess;

            const methodCall = new FunctionCall(
                getNextId(),
                src,
                'tuple()',
                undefined,
                FunctionCallKind.FunctionCall,
                methodAccess,
                []
            );
            (context as any).register(methodCall);
            (methodAccess as any).parent = methodCall;

            const pushPopStmt = new ExpressionStatement(
                getNextId(),
                src,
                methodCall
            );
            (context as any).register(pushPopStmt);
            (methodCall as any).parent = pushPopStmt;

            // Replace vInitialValue with array.length.
            (varDeclStmt as any).vInitialValue = lengthClone;
            (lengthClone as any).parent = varDeclStmt;

            // Choose the insertion position based on prefix vs postfix.
            if (node.prefix) {
                // Prefix (++arr.length): execute push/pop first, then capture the value.
                (parentBlock as any).insertBefore(pushPopStmt, varDeclStmt);
            } else {
                // Postfix (arr.length++): capture first, then execute push/pop.
                (parentBlock as any).insertAfter(pushPopStmt, varDeclStmt);
            }

            const arrayName = this.getExpressionName(arrayExpr);
            console.log(`[ArrayLengthAssignment] Converted value capture: '${node.prefix ? operator : ''}${arrayName}.length${node.prefix ? '' : operator}' → '${arrayName}.length' + '${arrayName}.${isPush ? 'push' : 'pop'}()'`);

        } catch (e) {
            console.warn(`[ArrayLengthAssignment] Failed to convert value-capture pattern: ${e}`);
        }
    }

    /**
     * Process assignment operations.
     * array.length += 1 → array.push()
     * array.length -= 1 → array.pop()
     * array.length = 0 → delete array
     * array.length = (array.length - 1) → array.pop()
     * array.length = (array.length + 1) → array.push()
     * array.length = N → while loop with push()/pop()
     */
    private processAssignment(node: Assignment, context: ASTContext): void {
        const operator = node.operator;
        const leftSide = node.vLeftHandSide;
        
        // Check whether the left-hand side is array.length.
        if (!isArrayLengthAccess(leftSide)) {
            return;
        }
        
        // Get the array expression.
        const arrayExpr = getArrayExpression(leftSide as MemberAccess);
        if (!arrayExpr) {
            return;
        }
        
        const rightSide = node.vRightHandSide;
        const rightValue = getLiteralValue(rightSide);
        
        if (operator === '=' && rightValue === 0) {
            // array.length = 0 → delete array
            this.convertToDelete(node, arrayExpr, context);
        } else if (operator === '+=' && rightValue === 1) {
            // array.length += 1 → array.push()
            this.convertToPush(node, arrayExpr, context);
        } else if (operator === '-=' && rightValue === 1) {
            // array.length -= 1 → array.pop()
            this.convertToPop(node, arrayExpr, context);
        } else if (operator === '=' && isLengthDecrementPattern(arrayExpr, rightSide)) {
            // array.length = (array.length - 1) → array.pop()
            console.log(`[ArrayLengthAssignment] Detected 'array.length = (array.length - 1)' pattern, converting to pop()`);
            this.convertToPop(node, arrayExpr, context);
        } else if (operator === '=' && isLengthIncrementPattern(arrayExpr, rightSide)) {
            // array.length = (array.length + 1) → array.push()
            console.log(`[ArrayLengthAssignment] Detected 'array.length = (array.length + 1)' pattern, converting to push()`);
            this.convertToPush(node, arrayExpr, context);
        } else if (operator === '=') {
            // array.length = N -> while loop
            this.convertToWhileLoop(node, arrayExpr, rightSide, context);
        } else if (operator === '+=') {
            // array.length += N -> loop that calls push() N times
            this.convertToAddLoop(node, arrayExpr, rightSide, context);
        } else if (operator === '-=') {
            // array.length -= N -> loop that calls pop() N times
            this.convertToSubLoop(node, arrayExpr, rightSide, context);
        }
    }

    /**
     * Convert to array.push().
     */
    private convertToPush(node: ASTNode, arrayExpr: ASTNode, context: ASTContext): void {
        try {
            let nextId = (context as any).lastId + 1;
            
            // Create the member access for array.push.
            const pushAccess = new MemberAccess(
                nextId++,
                node.src || '0:0:0',
                'function ()',  // typeString
                undefined,      // typeIdentifier
                arrayExpr as any,
                'push',
                -1  // referencedDeclaration
            );
            (context as any).register(pushAccess);
            
            // Create the push() function call.
            const pushCall = new FunctionCall(
                nextId++,
                node.src || '0:0:0',
                'tuple()',  // typeString (push returns nothing or the pushed element)
                undefined,  // typeIdentifier
                FunctionCallKind.FunctionCall,
                pushAccess,
                []  // arguments
            );
            (context as any).register(pushCall);
            
            // Set parent-child relationships.
            (arrayExpr as any).parent = pushAccess;
            (pushAccess as any).parent = pushCall;
            
            // Replace the original node.
            this.replaceNode(node, pushCall, context);
            
        } catch (e) {
            console.warn(`[ArrayLengthAssignment] Failed to convert to push(): ${e}`);
        }
    }

    /**
     * Convert to array.pop().
     */
    private convertToPop(node: ASTNode, arrayExpr: ASTNode, context: ASTContext): void {
        try {
            let nextId = (context as any).lastId + 1;
            
            // Create the member access for array.pop.
            const popAccess = new MemberAccess(
                nextId++,
                node.src || '0:0:0',
                'function ()',  // typeString
                undefined,      // typeIdentifier
                arrayExpr as any,
                'pop',
                -1  // referencedDeclaration
            );
            (context as any).register(popAccess);
            
            // Create the pop() function call.
            const popCall = new FunctionCall(
                nextId++,
                node.src || '0:0:0',
                'tuple()',  // typeString
                undefined,  // typeIdentifier
                FunctionCallKind.FunctionCall,
                popAccess,
                []  // arguments
            );
            (context as any).register(popCall);
            
            // Set parent-child relationships.
            (arrayExpr as any).parent = popAccess;
            (popAccess as any).parent = popCall;
            
            // Replace the original node.
            this.replaceNode(node, popCall, context);
            
        } catch (e) {
            console.warn(`[ArrayLengthAssignment] Failed to convert to pop(): ${e}`);
        }
    }

    /**
     * Convert to delete array for array.length = 0.
     */
    private convertToDelete(node: ASTNode, arrayExpr: ASTNode, context: ASTContext): void {
        try {
            let nextId = (context as any).lastId + 1;
            
            // Create the delete unary operation.
            // Constructor: (id, src, typeString, typeIdentifier, prefix, operator, subExpression, userFunction?, raw?)
            const deleteOp = new UnaryOperation(
                nextId++,
                node.src || '0:0:0',
                'tuple()',  // typeString
                undefined,  // typeIdentifier
                true,       // prefix (delete is a prefix operator)
                'delete',
                arrayExpr as any
            );
            (context as any).register(deleteOp);
            
            // Set parent-child relationships.
            (arrayExpr as any).parent = deleteOp;
            
            // Replace the original node.
            this.replaceNode(node, deleteOp, context);
            
        } catch (e) {
            console.warn(`[ArrayLengthAssignment] Failed to convert to delete: ${e}`);
        }
    }

    /**
     * Add a warning comment marker for cases that are difficult to convert automatically.
     */
    private addWarningComment(
        node: ASTNode, 
        arrayExpr: ASTNode, 
        rightSide: ASTNode, 
        context: ASTContext,
        operator?: string
    ): void {
        // solc-typed-ast cannot insert comments directly, so emit a warning and
        // attach the message to the node instead.
        const arrayName = this.getExpressionName(arrayExpr);
        
        let message: string;
        if (operator === '+=') {
            message = `⚠️ MANUAL FIX REQUIRED: Replace '${arrayName}.length += N' with a loop calling push() N times`;
        } else if (operator === '-=') {
            message = `⚠️ MANUAL FIX REQUIRED: Replace '${arrayName}.length -= N' with a loop calling pop() N times`;
        } else {
            message = `⚠️ MANUAL FIX REQUIRED: Replace '${arrayName}.length = N' with appropriate push()/pop() calls or array reassignment`;
        }
        
        console.warn(`[ArrayLengthAssignment] ${message}`);
        
          // Attach the warning to the node; it may later be rendered as a comment.
        (node as any)._upgradeWarning = message;
    }

    /**
      * Convert array.length = N into a while loop.
      * Result:
     * while (array.length != N) {
     *     if (array.length > N) {
     *         array.pop();
     *     } else {
     *         array.push();
     *     }
     * }
     */
    private convertToWhileLoop(
        node: ASTNode, 
        arrayExpr: ASTNode, 
        targetValue: ASTNode, 
        context: ASTContext
    ): void {
        try {
            let nextId = (context as any).lastId ? (context as any).lastId + 1 : 100000;
            const getNextId = () => nextId++;
            const src = node.src || '0:0:0';
            
            // Helper for creating array.length references.
            const createArrayLength = (): Expression => {
                const arrayClone = this.cloneExpression(arrayExpr, getNextId, src);
                const lengthAccess = new MemberAccess(
                    getNextId(),
                    src,
                    'uint256',
                    undefined,
                    arrayClone as Expression,
                    'length',
                    -1
                );
                (context as any).register(lengthAccess);
                (arrayClone as any).parent = lengthAccess;
                return lengthAccess;
            };

            // Helper for creating array.pop().
            const createPopCall = () => {
                const arrayClone = this.cloneExpression(arrayExpr, getNextId, src);
                const popAccess = new MemberAccess(
                    getNextId(),
                    src,
                    'function ()',
                    undefined,
                    arrayClone as Expression,
                    'pop',
                    -1
                );
                (context as any).register(popAccess);
                (arrayClone as any).parent = popAccess;

                const popCall = new FunctionCall(
                    getNextId(),
                    src,
                    'tuple()',
                    undefined,
                    FunctionCallKind.FunctionCall,
                    popAccess,
                    []
                );
                (context as any).register(popCall);
                (popAccess as any).parent = popCall;

                const popStatement = new ExpressionStatement(
                    getNextId(),
                    src,
                    popCall
                );
                (context as any).register(popStatement);
                (popCall as any).parent = popStatement;

                return popStatement;
            };

            // Helper for creating array.push().
            const createPushCall = () => {
                const arrayClone = this.cloneExpression(arrayExpr, getNextId, src);
                const pushAccess = new MemberAccess(
                    getNextId(),
                    src,
                    'function ()',
                    undefined,
                    arrayClone as Expression,
                    'push',
                    -1
                );
                (context as any).register(pushAccess);
                (arrayClone as any).parent = pushAccess;

                const pushCall = new FunctionCall(
                    getNextId(),
                    src,
                    'tuple()',
                    undefined,
                    FunctionCallKind.FunctionCall,
                    pushAccess,
                    []
                );
                (context as any).register(pushCall);
                (pushAccess as any).parent = pushCall;

                const pushStatement = new ExpressionStatement(
                    getNextId(),
                    src,
                    pushCall
                );
                (context as any).register(pushStatement);
                (pushCall as any).parent = pushStatement;

                return pushStatement;
            };

            // 1. while condition: array.length != N
            const targetClone = this.cloneExpression(targetValue, getNextId, src) as Expression;
            const whileCondition = new BinaryOperation(
                getNextId(),
                src,
                'bool',
                undefined,
                '!=',
                createArrayLength(),
                targetClone
            );
            (context as any).register(whileCondition);

            // 2. if condition: array.length > N
            const targetClone2 = this.cloneExpression(targetValue, getNextId, src) as Expression;
            const ifCondition = new BinaryOperation(
                getNextId(),
                src,
                'bool',
                undefined,
                '>',
                createArrayLength(),
                targetClone2
            );
            (context as any).register(ifCondition);

            // 3. True branch of the if statement (pop()).
            const popStatement = createPopCall();
            const trueBlock = new Block(
                getNextId(),
                src,
                [popStatement]
            );
            (context as any).register(trueBlock);
            (popStatement as any).parent = trueBlock;

            // 4. False branch of the if statement (push()).
            const pushStatement = createPushCall();
            const falseBlock = new Block(
                getNextId(),
                src,
                [pushStatement]
            );
            (context as any).register(falseBlock);
            (pushStatement as any).parent = falseBlock;

            // 5. Create the if statement.
            const ifStatement = new IfStatement(
                getNextId(),
                src,
                ifCondition,
                trueBlock,
                falseBlock
            );
            (context as any).register(ifStatement);
            (ifCondition as any).parent = ifStatement;
            (trueBlock as any).parent = ifStatement;
            (falseBlock as any).parent = ifStatement;

            // 6. Create the while body block.
            const whileBody = new Block(
                getNextId(),
                src,
                [ifStatement]
            );
            (context as any).register(whileBody);
            (ifStatement as any).parent = whileBody;

            // 7. Create the while statement.
            const whileStatement = new WhileStatement(
                getNextId(),
                src,
                whileCondition,
                whileBody
            );
            (context as any).register(whileStatement);
            (whileCondition as any).parent = whileStatement;
            (whileBody as any).parent = whileStatement;

            // Set parent relationships and replace the original statement.
            this.replaceStatement(node, whileStatement, context);

            console.log(`[ArrayLengthAssignment] Converted '${this.getExpressionName(arrayExpr)}.length = N' to while loop with push()/pop()`);

        } catch (e) {
            console.warn(`[ArrayLengthAssignment] Failed to convert to while loop: ${e}`);
            // Fallback: attach a warning marker.
            this.addWarningComment(node, arrayExpr, targetValue, context);
        }
    }

    /**
     * Convert array.length += N into a push loop.
     * Result:
     * { uint256 _i = 0; while (_i < N) { array.push(); _i++; } }
     */
    private convertToAddLoop(
        node: ASTNode, 
        arrayExpr: ASTNode, 
        countValue: ASTNode, 
        context: ASTContext
    ): void {
        try {
            let nextId = (context as any).lastId ? (context as any).lastId + 1 : 100000;
            const getNextId = () => nextId++;
            const src = node.src || '0:0:0';

            // Helper for creating array.push().
            const createPushCall = () => {
                const arrayClone = this.cloneExpression(arrayExpr, getNextId, src);
                const pushAccess = new MemberAccess(
                    getNextId(),
                    src,
                    'function ()',
                    undefined,
                    arrayClone as Expression,
                    'push',
                    -1
                );
                (context as any).register(pushAccess);
                (arrayClone as any).parent = pushAccess;

                const pushCall = new FunctionCall(
                    getNextId(),
                    src,
                    'tuple()',
                    undefined,
                    FunctionCallKind.FunctionCall,
                    pushAccess,
                    []
                );
                (context as any).register(pushCall);
                (pushAccess as any).parent = pushCall;

                const pushStatement = new ExpressionStatement(
                    getNextId(),
                    src,
                    pushCall
                );
                (context as any).register(pushStatement);
                (pushCall as any).parent = pushStatement;

                return pushStatement;
            };

            // Create the literal 0 for the counter variable.
            const zeroLiteral = new Literal(
                getNextId(),
                src,
                'uint256',
                undefined,
                LiteralKind.Number,
                '',
                '0'
            );
            (context as any).register(zeroLiteral);

            // Declare the counter variable _i: uint256 _i = 0.
            const counterVar = new Identifier(
                getNextId(),
                src,
                'uint256',
                undefined,
                '_i',
                -1
            );
            (context as any).register(counterVar);

            // while condition: _i < N
            const countClone = this.cloneExpression(countValue, getNextId, src) as Expression;
            const counterRef1 = new Identifier(
                getNextId(),
                src,
                'uint256',
                undefined,
                '_i',
                -1
            );
            (context as any).register(counterRef1);
            
            const whileCondition = new BinaryOperation(
                getNextId(),
                src,
                'bool',
                undefined,
                '<',
                counterRef1,
                countClone
            );
            (context as any).register(whileCondition);

            // Increment _i++.
            const counterRef2 = new Identifier(
                getNextId(),
                src,
                'uint256',
                undefined,
                '_i',
                -1
            );
            (context as any).register(counterRef2);

            const incrementOp = new UnaryOperation(
                getNextId(),
                src,
                'uint256',
                undefined,
                false, // postfix
                '++',
                counterRef2
            );
            (context as any).register(incrementOp);
            (counterRef2 as any).parent = incrementOp;

            const incrementStatement = new ExpressionStatement(
                getNextId(),
                src,
                incrementOp
            );
            (context as any).register(incrementStatement);
            (incrementOp as any).parent = incrementStatement;

            // push statement
            const pushStatement = createPushCall();

            // while body: { array.push(); _i++; }
            const whileBody = new Block(
                getNextId(),
                src,
                [pushStatement, incrementStatement]
            );
            (context as any).register(whileBody);
            (pushStatement as any).parent = whileBody;
            (incrementStatement as any).parent = whileBody;

            // Create the while statement.
            const whileStatement = new WhileStatement(
                getNextId(),
                src,
                whileCondition,
                whileBody
            );
            (context as any).register(whileStatement);
            (whileCondition as any).parent = whileStatement;
            (whileBody as any).parent = whileStatement;

            // Replace the original statement with the simplified while statement.
            this.replaceStatement(node, whileStatement, context);

            // Note: the counter variable declaration may still need to be added manually.
            console.log(`[ArrayLengthAssignment] Converted '${this.getExpressionName(arrayExpr)}.length += N' to while loop with push(). Note: Counter variable '_i' may need manual declaration.`);

        } catch (e) {
            console.warn(`[ArrayLengthAssignment] Failed to convert add loop: ${e}`);
            this.addWarningComment(node, arrayExpr, countValue, context, '+=');
        }
    }

    /**
     * Convert array.length -= N into a pop loop.
     * Result:
     * { uint256 _i = 0; while (_i < N) { array.pop(); _i++; } }
     */
    private convertToSubLoop(
        node: ASTNode, 
        arrayExpr: ASTNode, 
        countValue: ASTNode, 
        context: ASTContext
    ): void {
        try {
            let nextId = (context as any).lastId ? (context as any).lastId + 1 : 100000;
            const getNextId = () => nextId++;
            const src = node.src || '0:0:0';

            // Helper for creating array.pop().
            const createPopCall = () => {
                const arrayClone = this.cloneExpression(arrayExpr, getNextId, src);
                const popAccess = new MemberAccess(
                    getNextId(),
                    src,
                    'function ()',
                    undefined,
                    arrayClone as Expression,
                    'pop',
                    -1
                );
                (context as any).register(popAccess);
                (arrayClone as any).parent = popAccess;

                const popCall = new FunctionCall(
                    getNextId(),
                    src,
                    'tuple()',
                    undefined,
                    FunctionCallKind.FunctionCall,
                    popAccess,
                    []
                );
                (context as any).register(popCall);
                (popAccess as any).parent = popCall;

                const popStatement = new ExpressionStatement(
                    getNextId(),
                    src,
                    popCall
                );
                (context as any).register(popStatement);
                (popCall as any).parent = popStatement;

                return popStatement;
            };

            // while condition: _i < N
            const countClone = this.cloneExpression(countValue, getNextId, src) as Expression;
            const counterRef1 = new Identifier(
                getNextId(),
                src,
                'uint256',
                undefined,
                '_i',
                -1
            );
            (context as any).register(counterRef1);
            
            const whileCondition = new BinaryOperation(
                getNextId(),
                src,
                'bool',
                undefined,
                '<',
                counterRef1,
                countClone
            );
            (context as any).register(whileCondition);

            // Increment _i++.
            const counterRef2 = new Identifier(
                getNextId(),
                src,
                'uint256',
                undefined,
                '_i',
                -1
            );
            (context as any).register(counterRef2);

            const incrementOp = new UnaryOperation(
                getNextId(),
                src,
                'uint256',
                undefined,
                false, // postfix
                '++',
                counterRef2
            );
            (context as any).register(incrementOp);
            (counterRef2 as any).parent = incrementOp;

            const incrementStatement = new ExpressionStatement(
                getNextId(),
                src,
                incrementOp
            );
            (context as any).register(incrementStatement);
            (incrementOp as any).parent = incrementStatement;

            // pop statement
            const popStatement = createPopCall();

            // while body: { array.pop(); _i++; }
            const whileBody = new Block(
                getNextId(),
                src,
                [popStatement, incrementStatement]
            );
            (context as any).register(whileBody);
            (popStatement as any).parent = whileBody;
            (incrementStatement as any).parent = whileBody;

            // Create the while statement.
            const whileStatement = new WhileStatement(
                getNextId(),
                src,
                whileCondition,
                whileBody
            );
            (context as any).register(whileStatement);
            (whileCondition as any).parent = whileStatement;
            (whileBody as any).parent = whileStatement;

            // Replace the original statement.
            this.replaceStatement(node, whileStatement, context);

            console.log(`[ArrayLengthAssignment] Converted '${this.getExpressionName(arrayExpr)}.length -= N' to while loop with pop(). Note: Counter variable '_i' may need manual declaration.`);

        } catch (e) {
            console.warn(`[ArrayLengthAssignment] Failed to convert sub loop: ${e}`);
            this.addWarningComment(node, arrayExpr, countValue, context, '-=');
        }
    }

    /**
     * Clone an expression for repeated use.
     */
    private cloneExpression(expr: ASTNode, getNextId: () => number, src: string): Expression {
        if (expr instanceof Identifier) {
            const clone = new Identifier(
                getNextId(),
                src,
                expr.typeString,
                undefined,
                expr.name,
                expr.referencedDeclaration
            );
            return clone;
        } else if (expr instanceof MemberAccess) {
            const baseClone = this.cloneExpression(expr.vExpression, getNextId, src);
            const clone = new MemberAccess(
                getNextId(),
                src,
                expr.typeString,
                undefined,
                baseClone,
                expr.memberName,
                expr.referencedDeclaration
            );
            (baseClone as any).parent = clone;
            return clone;
        } else if (expr instanceof Literal) {
            const clone = new Literal(
                getNextId(),
                src,
                expr.typeString,
                undefined,
                expr.kind,
                expr.hexValue,
                expr.value
            );
            return clone;
        } else if (expr instanceof IndexAccess) {
            const baseClone = this.cloneExpression(expr.vBaseExpression, getNextId, src);
            const indexClone = expr.vIndexExpression 
                ? this.cloneExpression(expr.vIndexExpression, getNextId, src)
                : undefined;
            const clone = new IndexAccess(
                getNextId(),
                src,
                expr.typeString,
                undefined,
                baseClone,
                indexClone
            );
            (baseClone as any).parent = clone;
            if (indexClone) {
                (indexClone as any).parent = clone;
            }
            return clone;
        }
        // Fallback: return the original expression.
        return expr as Expression;
    }

    /**
     * Replace a statement, promoting ExpressionStatement to WhileStatement when needed.
     */
    private replaceStatement(oldNode: ASTNode, newNode: ASTNode, context: ASTContext): void {
        // Find the surrounding ExpressionStatement.
        let targetNode: ASTNode = oldNode;
        if (!(oldNode instanceof ExpressionStatement) && oldNode.parent instanceof ExpressionStatement) {
            targetNode = oldNode.parent;
        }
        
        const parent = targetNode.parent;
        if (!parent) {
            return;
        }

        if (typeof (parent as any).insertBefore === 'function' && typeof (parent as any).removeChild === 'function') {
            (parent as any).insertBefore(newNode, targetNode);
            (newNode as any).parent = parent;
            (parent as any).removeChild(targetNode);
            return;
        }

        // Replace within vStatements for Block, SourceUnit, and similar nodes.
        if ((parent as any).vStatements && Array.isArray((parent as any).vStatements)) {
            const statements = (parent as any).vStatements;
            const index = statements.indexOf(targetNode);
            if (index !== -1) {
                statements[index] = newNode;
                (newNode as any).parent = parent;
                return;
            }
        }

        // Fall back to searching array and property children.
        for (const key of Object.keys(parent)) {
            const value = (parent as any)[key];
            if (value === targetNode) {
                (parent as any)[key] = newNode;
                (newNode as any).parent = parent;
                return;
            }
            if (Array.isArray(value)) {
                const index = value.indexOf(targetNode);
                if (index !== -1) {
                    value[index] = newNode;
                    (newNode as any).parent = parent;
                    return;
                }
            }
        }
    }

    /**
     * Get a readable expression name for logging.
     */
    private getExpressionName(expr: ASTNode): string {
        if (expr instanceof Identifier) {
            return expr.name;
        } else if (expr instanceof MemberAccess) {
            return `${this.getExpressionName(expr.vExpression)}.${expr.memberName}`;
        }
        return 'array';
    }

    /**
     * Replace a node.
     */
    private replaceNode(oldNode: ASTNode, newNode: ASTNode, context: ASTContext): void {
        const parent = oldNode.parent;
        if (!parent) {
            return;
        }

        if (replaceChildInParent(parent, oldNode, newNode)) {
            (newNode as any).parent = parent;
        }
    }
}
