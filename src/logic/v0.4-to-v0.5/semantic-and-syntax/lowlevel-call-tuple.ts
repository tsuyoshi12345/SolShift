/**
 * Convert low-level call return values into tuples.
 *
 * Since Solidity 0.5 and later return (bool, bytes memory) from low-level
 * calls, this upgrader handles the cases that require rewriting.
 *
 * Supported cases:
 *   1. bool success = addr.call(...) → (bool success, bytes memory data) = addr.call(...)
 *   2. if (addr.call(...)) → (bool _success, ) = addr.call(...); if (_success)
 *   3. if (!addr.call(...)) → (bool _success, ) = addr.call(...); if (!_success)
 *   4. if (!(addr.call(...))) → (bool _success, ) = addr.call(...); if (!_success)
 *   5. return addr.call(...) → (bool _result, ) = addr.call(...); return _result;
 *   6. require(addr.call(...)) → (bool _success, ) = addr.call(...); require(_success);
 *   7. Supports .call.value().gas() chains as well
 */
import {
    ASTContext,
    ASTNode,
    Assignment,
    BinaryOperation,
    Block,
    DataLocation,
    Expression,
    ExpressionStatement,
    FunctionCall,
    FunctionDefinition,
    Identifier,
    IfStatement,
    Literal,
    MemberAccess,
    Mutability,
    Return,
    StateVariableVisibility,
    Statement,
    TupleExpression,
    UnaryOperation,
    VariableDeclaration,
    VariableDeclarationStatement
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

const TARGET_MEMBERS = new Set(['call', 'delegatecall', 'staticcall']);

export class LowLevelCallTupleUpgrader extends BaseASTUpgrader<ASTNode> {
    readonly name = 'LowLevelCallTupleUpgrader';
    readonly description = 'Convert low-level call return values into (bool, bytes memory) tuples';

    // Track nodes that have already been processed to avoid duplicate work.
    private processedNodes: Set<number> = new Set();

    isSupportedNode(node: ASTNode): node is ASTNode {
        // Target VariableDeclarationStatement, IfStatement, Return, and ExpressionStatement.
        return node instanceof VariableDeclarationStatement || 
               node instanceof IfStatement ||
               node instanceof Return ||
               node instanceof ExpressionStatement;
    }

    process(node: ASTNode, context: ASTContext): void {
        // Skip nodes that have already been handled.
        if (this.processedNodes.has(node.id)) return;

        const sizeBefore = this.processedNodes.size;

        if (node instanceof VariableDeclarationStatement) {
            this.processVariableDeclaration(node, context);
        } else if (node instanceof IfStatement) {
            this.processIfStatement(node, context);
        } else if (node instanceof Return) {
            this.processReturnStatement(node, context);
        } else if (node instanceof ExpressionStatement) {
            this.processExpressionStatement(node, context);
        }

        // If a low-level call was rewritten, change the parent function from view
        // to nonpayable because .call() is treated as potentially state-changing in 0.5.
        if (this.processedNodes.size > sizeBefore) {
            this.removeViewIfNeeded(node);
        }
    }

    /**
     * Remove the view modifier from functions that contain low-level calls.
     * In Solidity 0.5 and later, .call() is treated as potentially state-changing,
     * so it cannot be used inside view functions.
     */
    private removeViewIfNeeded(node: ASTNode): void {
        let current: ASTNode | undefined = node.parent;
        while (current) {
            if (current instanceof FunctionDefinition) {
                if (current.stateMutability === 'view') {
                    (current as any).stateMutability = 'nonpayable';
                    console.log(`[APPLIED] LowLevelCallTupleUpgrader: Removed view from ${current.name || '(fallback)'}() because it uses a low-level call`);
                }
                return;
            }
            current = current.parent;
        }
    }

    /**
     * Handle the VariableDeclarationStatement pattern.
     * bool success = addr.call(...) → (bool success, bytes memory data) = addr.call(...)
     */
    private processVariableDeclaration(node: VariableDeclarationStatement, context: ASTContext): void {
        // Skip when there are already multiple declarations or there is no initializer.
        if (node.vDeclarations.length !== 1) return;
        if (!node.vInitialValue || !(node.vInitialValue instanceof FunctionCall)) return;

        const declaration = node.vDeclarations[0];

        // Only handle bool declarations.
        if (!declaration.typeString?.startsWith('bool')) return;

        // Check whether this is a low-level call / delegatecall / staticcall.
        if (!this.isLowLevelCall(node.vInitialValue)) return;

        // Avoid re-adding when already expanded; only handle single-assignment cases.
        if (node.assignments.length !== 1) return;

        // Collect variable names used in the scope to avoid collisions.
        const usedNames = this.collectUsedNames(node, context);
        
        // Choose a data variable name, using a different one if needed.
        const dataName = this.generateUniqueName('data', usedNames);

        // Create the bytes memory data variable.
        let nextId = context.lastId + 1;
        const dataDecl = new VariableDeclaration(
            nextId++,
            declaration.src,
            false, // constant
            false, // indexed
            dataName,
            declaration.scope,
            false, // stateVariable
            DataLocation.Memory,
            StateVariableVisibility.Internal,
            Mutability.Mutable,
            'bytes',  // typeString - memory is already specified by DataLocation
            't_bytes_memory_ptr'
        );
        context.register(dataDecl);

        node.vDeclarations.push(dataDecl);
        node.assignments = [...node.assignments, dataDecl.id];
        
        this.processedNodes.add(node.id);
        
        console.log(`[APPLIED] LowLevelCallTupleUpgrader: ${declaration.name}: bool → (bool, bytes memory ${dataName})`);
    }

    /**
     * Unwrap a TupleExpression and return the inner expression.
     * (expr) → expr
     */
    private unwrapTupleExpression(expr: Expression): Expression {
        // If the TupleExpression contains only one element, unwrap it.
        if (expr instanceof TupleExpression && !expr.isInlineArray) {
            const components = expr.vOriginalComponents;
            if (components.length === 1 && components[0]) {
                return this.unwrapTupleExpression(components[0]);
            }
        }
        return expr;
    }

    /**
     * Extract a FunctionCall from an expression that contains a low-level call.
     * Handles UnaryOperation (!), BinaryOperation (== false / == true), and
     * unwraps TupleExpression parentheses: !(call()) → !call().
     */
    private extractLowLevelCall(expr: Expression): { call: FunctionCall; isNegated: boolean } | null {
        // Unwrap any TupleExpression layers.
        const unwrapped = this.unwrapTupleExpression(expr);
        
        // Direct FunctionCall case.
        if (unwrapped instanceof FunctionCall && this.isLowLevelCall(unwrapped)) {
            return { call: unwrapped, isNegated: false };
        }
        
        // UnaryOperation (!) case.
        if (unwrapped instanceof UnaryOperation && unwrapped.operator === '!') {
            // Unwrap TupleExpression inside the negation as well.
            const subExpr = this.unwrapTupleExpression(unwrapped.vSubExpression);
            if (subExpr instanceof FunctionCall && this.isLowLevelCall(subExpr)) {
                return { call: subExpr, isNegated: true };
            }
        }

        // BinaryOperation (== false / == true) case.
        // addr.call() == false → isNegated: true
        // addr.call() == true  → isNegated: false
        if (unwrapped instanceof BinaryOperation && (unwrapped.operator === '==' || unwrapped.operator === '!=')) {
            const left = this.unwrapTupleExpression(unwrapped.vLeftExpression);
            const right = this.unwrapTupleExpression(unwrapped.vRightExpression);
            
            // left is the call, right is a bool literal.
            if (left instanceof FunctionCall && this.isLowLevelCall(left) && right instanceof Literal) {
                const boolVal = right.value;
                if (boolVal === 'false' || boolVal === 'true') {
                    // == false → negated, == true → not negated
                    // != false → not negated, != true → negated
                    const isEq = unwrapped.operator === '==';
                    const isFalse = boolVal === 'false';
                    const isNegated = isEq ? isFalse : !isFalse;
                    return { call: left, isNegated };
                }
            }
            // right is the call, left is a bool literal.
            if (right instanceof FunctionCall && this.isLowLevelCall(right) && left instanceof Literal) {
                const boolVal = left.value;
                if (boolVal === 'false' || boolVal === 'true') {
                    const isEq = unwrapped.operator === '==';
                    const isFalse = boolVal === 'false';
                    const isNegated = isEq ? isFalse : !isFalse;
                    return { call: right, isNegated };
                }
            }
        }
        
        return null;
    }

    /**
     * Handle the IfStatement pattern.
     * if (addr.call(...)) → (bool _success, ) = addr.call(...); if (_success)
     * if (!addr.call(...)) → (bool _success, ) = addr.call(...); if (!_success)
     */
    private processIfStatement(node: IfStatement, context: ASTContext): void {
        // Ensure the node has not already been processed.
        if (this.processedNodes.has(node.id)) return;

        // Extract the low-level call, even if it is negated.
        const callInfo = this.extractLowLevelCall(node.vCondition);
        if (!callInfo) return;

        const { call: originalCall, isNegated } = callInfo;

        const usedNames = this.collectUsedNames(node, context);
        const successVarName = this.generateUniqueName('_callSuccess', usedNames);

        let nextId = context.lastId + 1;

        // Create the variable declaration: (bool _callSuccess, ) = addr.call(...)
        const successDecl = new VariableDeclaration(
            nextId++,
            node.src,
            false, // constant
            false, // indexed
            successVarName,
            node.id, // scope
            false, // stateVariable
            DataLocation.Default,
            StateVariableVisibility.Internal,
            Mutability.Mutable,
            'bool',
            't_bool'
        );
        context.register(successDecl);

        // Create the new VariableDeclarationStatement.
        const varDeclStmt = new VariableDeclarationStatement(
            nextId++,
            node.src,
            [successDecl.id, null], // assignments: successDecl id, ignore the second slot
            [successDecl],         // declarations
            originalCall           // initialValue
        );
        context.register(varDeclStmt);

        // Replace the condition with an Identifier for successVarName.
        const successIdentifier = new Identifier(
            nextId++,
            node.src,
            'bool',
            't_bool',
            successVarName,
            successDecl.id
        );
        context.register(successIdentifier);

        // Wrap it in ! when the original call was negated.
        let newCondition: Expression;
        if (isNegated) {
            const negatedIdentifier = new UnaryOperation(
                nextId++,
                node.src,
                'bool',
                't_bool',
                true, // prefix
                '!',
                successIdentifier
            );
            context.register(negatedIdentifier);
            newCondition = negatedIdentifier;
        } else {
            newCondition = successIdentifier;
        }

        // Replace the IfStatement condition.
        (node as any).vCondition = newCondition;
        newCondition.parent = node;

        // Insert the VariableDeclarationStatement before the IfStatement.
        this.insertStatementBefore(node, varDeclStmt, context);

        this.processedNodes.add(node.id);
        
        const negStr = isNegated ? '!' : '';
        console.log(`[APPLIED] LowLevelCallTupleUpgrader: if(${negStr}call()) → (bool ${successVarName}, ) = call(); if(${negStr}${successVarName})`);
    }

    /**
     * Handle the ExpressionStatement pattern.
     * require(addr.call(...)) → (bool _success, ) = addr.call(...); require(_success);
     * bool var; var = addr.call(...) → (bool var, ) = addr.call(...);
     */
    private processExpressionStatement(node: ExpressionStatement, context: ASTContext): void {
        // Ensure the node has not already been processed.
        if (this.processedNodes.has(node.id)) return;

        // Assignment case: bool var = ...; var = addr.call(...)
        if (node.vExpression instanceof Assignment) {
            this.processAssignmentExpression(node, node.vExpression, context);
            return;
        }

        // Check for FunctionCall (require/assert).
        if (!(node.vExpression instanceof FunctionCall)) return;

        const outerCall = node.vExpression;
        const callee = outerCall.vExpression;

        // Only handle require or assert.
        if (!(callee instanceof Identifier)) return;
        if (callee.name !== 'require' && callee.name !== 'assert') return;

        // Ensure there is at least one argument.
        if (outerCall.vArguments.length < 1) return;

        const firstArg = outerCall.vArguments[0];

        // Check whether the argument is a low-level call, even if negated.
        const callInfo = this.extractLowLevelCall(firstArg);
        if (!callInfo) {
            // If it does not match directly, look for a nested low-level call in the expression tree.
            // Example: require((!call(...)) || condition)
            this.processNestedLowLevelCall(node, outerCall, context);
            return;
        }

        const { call: originalCall, isNegated } = callInfo;

        const usedNames = this.collectUsedNames(node, context);
        const successVarName = this.generateUniqueName('_callSuccess', usedNames);

        let nextId = context.lastId + 1;

        // Create the variable declaration: (bool _callSuccess, ) = addr.call(...)
        const successDecl = new VariableDeclaration(
            nextId++,
            node.src,
            false, // constant
            false, // indexed
            successVarName,
            node.id, // scope
            false, // stateVariable
            DataLocation.Default,
            StateVariableVisibility.Internal,
            Mutability.Mutable,
            'bool',
            't_bool'
        );
        context.register(successDecl);

        // Create the new VariableDeclarationStatement.
        const varDeclStmt = new VariableDeclarationStatement(
            nextId++,
            node.src,
            [successDecl.id, null],
            [successDecl],
            originalCall
        );
        context.register(varDeclStmt);

        // Replace the argument with an Identifier for successVarName.
        const successIdentifier = new Identifier(
            nextId++,
            node.src,
            'bool',
            't_bool',
            successVarName,
            successDecl.id
        );
        context.register(successIdentifier);

        // Wrap it in ! when the original call was negated.
        let newArg: Expression;
        if (isNegated) {
            const negatedIdentifier = new UnaryOperation(
                nextId++,
                node.src,
                'bool',
                't_bool',
                true, // prefix
                '!',
                successIdentifier
            );
            context.register(negatedIdentifier);
            newArg = negatedIdentifier;
        } else {
            newArg = successIdentifier;
        }

        // Replace the require/assert argument.
        outerCall.vArguments[0] = newArg;
        newArg.parent = outerCall;

        // Insert the VariableDeclarationStatement before the ExpressionStatement.
        this.insertStatementBefore(node, varDeclStmt, context);

        this.processedNodes.add(node.id);

        const negStr = isNegated ? '!' : '';
        console.log(`[APPLIED] LowLevelCallTupleUpgrader: ${callee.name}(${negStr}call()) → (bool ${successVarName}, ) = call(); ${callee.name}(${negStr}${successVarName})`);
    }

    /**
     * Handle the Assignment expression pattern.
     * Convert bool var = addr.call(...) inside an ExpressionStatement to
     * (bool var, ) = addr.call(...);
     *
     * Target example: _callSuccess = address(this).call(abi.encodeWithSelector(...))
     */
    private processAssignmentExpression(
        node: ExpressionStatement,
        assignment: Assignment,
        context: ASTContext
    ): void {
        const rhs = assignment.vRightHandSide;
        
        // Skip when the RHS is not a low-level call.
        if (!(rhs instanceof FunctionCall) || !this.isLowLevelCall(rhs)) return;
        
        // Skip when the LHS is not a bool Identifier.
        const lhs = assignment.vLeftHandSide;
        if (!(lhs instanceof Identifier)) return;
        if (!lhs.typeString?.startsWith('bool')) return;

        // Find the variable declaration for the LHS.
        const refDeclId = lhs.referencedDeclaration;
        if (refDeclId <= 0) return;

        const usedNames = this.collectUsedNames(node, context);
        const dataName = this.generateUniqueName('data', usedNames);

        let nextId = context.lastId + 1;

        // Reference the original variable declaration.
        // Replace the Assignment with a new VariableDeclarationStatement:
        //   _callSuccess = addr.call(...) → (bool _callSuccess, bytes memory data) = addr.call(...)
        
        // Resolve the original bool variable declaration.
        let originalDecl: VariableDeclaration | null = null;
        try {
            const refNode = context.locate(refDeclId);
            if (refNode instanceof VariableDeclaration) {
                originalDecl = refNode;
            }
        } catch {
            // Ignore lookup failures.
        }

        // Create the bytes memory data variable.
        const dataDecl = new VariableDeclaration(
            nextId++,
            node.src,
            false, // constant
            false, // indexed
            dataName,
            node.id, // scope
            false, // stateVariable
            DataLocation.Memory,
            StateVariableVisibility.Internal,
            Mutability.Mutable,
            'bytes',  // typeString
            't_bytes_memory_ptr'
        );
        context.register(dataDecl);

        // Create the new declaration for the bool variable.
        const boolDecl = new VariableDeclaration(
            nextId++,
            node.src,
            false, // constant
            false, // indexed
            lhs.name,
            node.id, // scope
            false, // stateVariable
            DataLocation.Default,
            StateVariableVisibility.Internal,
            Mutability.Mutable,
            'bool',
            't_bool'
        );
        context.register(boolDecl);

        // (bool _callSuccess, bytes memory data) = addr.call(...)
        const varDeclStmt = new VariableDeclarationStatement(
            nextId++,
            node.src,
            [boolDecl.id, dataDecl.id],
            [boolDecl, dataDecl],
            rhs // initialValue = original call()
        );
        context.register(varDeclStmt);

        // Replace the original ExpressionStatement with the VariableDeclarationStatement.
        const parent = node.parent;
        if (parent instanceof Block) {
            // Find and remove the original "bool _callSuccess;" declaration.
            if (originalDecl) {
                const declStmt = originalDecl.parent;
                if (declStmt instanceof VariableDeclarationStatement) {
                    // Ensure it belongs to the same block.
                    const stmts = parent.vStatements;
                    const declIdx = stmts.indexOf(declStmt as any);
                    if (declIdx >= 0) {
                        parent.removeChild(declStmt);
                    }
                }
            }

            // Replace the ExpressionStatement with the VariableDeclarationStatement.
            parent.replaceChild(varDeclStmt, node);
            varDeclStmt.parent = parent;
        }

        this.processedNodes.add(node.id);

        console.log(
            `[APPLIED] LowLevelCallTupleUpgrader: ${lhs.name} = call() → ` +
            `(bool ${lhs.name}, bytes memory ${dataName}) = call()`
        );
    }

    /**
     * Find a low-level call nested inside an expression tree and extract it into a variable.
     *
     * Pattern: require((!addr.call(...)) || condition)
     * →  (bool _callSuccess, ) = addr.call(...);
     *    require((!_callSuccess) || condition);
     */
    private processNestedLowLevelCall(
        node: ExpressionStatement,
        outerCall: FunctionCall,
        context: ASTContext
    ): void {
        // Recursively walk the expression tree to find the low-level call.
        const found = this.findLowLevelCallInExpression(outerCall.vArguments[0]);
        if (!found) return;

        const { call: originalCall, callParent, parentProp, isNegated } = found;

        const usedNames = this.collectUsedNames(node, context);
        const successVarName = this.generateUniqueName('_callSuccess', usedNames);

        let nextId = context.lastId + 1;

        // Create the variable declaration: (bool _callSuccess, ) = addr.call(...)
        const successDecl = new VariableDeclaration(
            nextId++,
            node.src,
            false, false, successVarName, node.id,
            false, DataLocation.Default,
            StateVariableVisibility.Internal, Mutability.Mutable,
            'bool', 't_bool'
        );
        context.register(successDecl);

        const varDeclStmt = new VariableDeclarationStatement(
            nextId++,
            node.src,
            [successDecl.id, null],
            [successDecl],
            originalCall
        );
        context.register(varDeclStmt);

        // Replace the original position with an Identifier for successVarName.
        const successIdentifier = new Identifier(
            nextId++,
            originalCall.src,
            'bool', 't_bool',
            successVarName,
            successDecl.id
        );
        context.register(successIdentifier);

        // Replace the original call with the Identifier based on the parent node type.
        if (callParent instanceof UnaryOperation && callParent.operator === '!') {
            // !call() → !_callSuccess (replace the subExpression)
            (callParent as any).vSubExpression = successIdentifier;
            successIdentifier.parent = callParent;
            // Fix the typeString to bool.
            (callParent as any).typeString = 'bool';
        } else if (callParent instanceof BinaryOperation) {
            // call() == false → _callSuccess == false, etc.
            if ((callParent as any).vLeftExpression === originalCall) {
                (callParent as any).vLeftExpression = successIdentifier;
            } else {
                (callParent as any).vRightExpression = successIdentifier;
            }
            successIdentifier.parent = callParent;
        } else if (callParent instanceof TupleExpression) {
            // (call()) — inside TupleExpression
            const comps = callParent.vOriginalComponents;
            for (let i = 0; i < comps.length; i++) {
                if (comps[i] === originalCall) {
                    comps[i] = successIdentifier;
                    successIdentifier.parent = callParent;
                    break;
                }
            }
        }

          // Insert the VariableDeclarationStatement before the parent node.
        this.insertStatementBefore(node, varDeclStmt, context);

        this.processedNodes.add(node.id);

          console.log(`[APPLIED] LowLevelCallTupleUpgrader: Extracted nested call() into variable ${successVarName}`);
    }

    /**
      * Recursively walk an expression tree to find a low-level call.
      */
    private findLowLevelCallInExpression(expr: Expression): {
        call: FunctionCall;
        callParent: Expression;
        parentProp: string;
        isNegated: boolean;
    } | null {
        // Direct FunctionCall check.
        if (expr instanceof FunctionCall && this.isLowLevelCall(expr)) {
            return { call: expr, callParent: expr, parentProp: '', isNegated: false };
        }

        // UnaryOperation case.
        if (expr instanceof UnaryOperation && expr.operator === '!') {
            const sub = this.unwrapTupleExpression(expr.vSubExpression);
            if (sub instanceof FunctionCall && this.isLowLevelCall(sub)) {
                return { call: sub, callParent: expr, parentProp: 'vSubExpression', isNegated: true };
            }
            // Continue searching deeper.
            const nested = this.findLowLevelCallInExpression(expr.vSubExpression);
            if (nested) return nested;
        }

        // BinaryOperation case.
        if (expr instanceof BinaryOperation) {
            const leftResult = this.findLowLevelCallInExpression(expr.vLeftExpression);
            if (leftResult) return leftResult;
            const rightResult = this.findLowLevelCallInExpression(expr.vRightExpression);
            if (rightResult) return rightResult;
        }

        // TupleExpression case.
        if (expr instanceof TupleExpression) {
            for (const comp of expr.vOriginalComponents) {
                if (comp) {
                    const result = this.findLowLevelCallInExpression(comp);
                    if (result) return result;
                }
            }
        }

        return null;
    }

    /**
     * Handle the Return statement pattern.
     * return addr.call(...) → (bool _result, ) = addr.call(...); return _result;
     */
    private processReturnStatement(node: Return, context: ASTContext): void {
        // Skip when there is no return value.
        if (!node.vExpression) return;

        // Check whether the return value is a FunctionCall.
        if (!(node.vExpression instanceof FunctionCall)) return;

        // Check whether it is a low-level call.
        if (!this.isLowLevelCall(node.vExpression)) return;

        // Ensure the node has not already been processed.
        if (this.processedNodes.has(node.id)) return;

        const usedNames = this.collectUsedNames(node, context);
        const resultVarName = this.generateUniqueName('_callResult', usedNames);

        let nextId = context.lastId + 1;

        // Create the variable declaration: (bool _callResult, ) = addr.call(...)
        const resultDecl = new VariableDeclaration(
            nextId++,
            node.src,
            false, // constant
            false, // indexed
            resultVarName,
            node.id, // scope
            false, // stateVariable
            DataLocation.Default,
            StateVariableVisibility.Internal,
            Mutability.Mutable,
            'bool',
            't_bool'
        );
        context.register(resultDecl);

        // Save the original FunctionCall.
        const originalCall = node.vExpression;

        // Create the new VariableDeclarationStatement.
        const varDeclStmt = new VariableDeclarationStatement(
            nextId++,
            node.src,
            [resultDecl.id, null], // assignments: resultDecl id, ignore the second slot
            [resultDecl],         // declarations
            originalCall           // initialValue
        );
        context.register(varDeclStmt);

        // Replace the Return value with an Identifier for resultVarName.
        const resultIdentifier = new Identifier(
            nextId++,
            node.src,
            'bool',
            't_bool',
            resultVarName,
            resultDecl.id
        );
        context.register(resultIdentifier);

        // Replace the Return value.
        (node as any).vExpression = resultIdentifier;
        resultIdentifier.parent = node;

        // Insert the VariableDeclarationStatement before the Return node.
        this.insertStatementBefore(node, varDeclStmt, context);

        this.processedNodes.add(node.id);
        
        console.log(`[APPLIED] LowLevelCallTupleUpgrader: return call() → (bool ${resultVarName}, ) = call(); return ${resultVarName}`);
    }

    /**
     * Check whether a call is a low-level call, including .value().gas() chains.
     */
    private isLowLevelCall(call: FunctionCall): boolean {
        let expr: Expression = call.vExpression;

        // Follow .value() and .gas() chains.
        // Pattern: addr.call.value(1 ether).gas(10000)("")
        //   → FunctionCall.vExpression is MemberAccess(gas)
        //   → its vExpression is FunctionCall(.value())
        //   → its vExpression is MemberAccess(value)
        //   → its vExpression is MemberAccess(call)
        while (expr instanceof FunctionCall) {
            expr = expr.vExpression;
        }

        while (expr instanceof MemberAccess) {
            if (TARGET_MEMBERS.has(expr.memberName)) {
                return true;
            }
            // For .value() or .gas(), keep walking upward.
            if (expr.memberName === 'value' || expr.memberName === 'gas') {
                expr = expr.vExpression;
                // If it is a FunctionCall, read its vExpression.
                if (expr instanceof FunctionCall) {
                    expr = expr.vExpression;
                }
            } else {
                break;
            }
        }

        return false;
    }

    /**
     * Generate a unique variable name.
     */
    private generateUniqueName(baseName: string, usedNames: Set<string>): string {
        if (!usedNames.has(baseName)) return baseName;
        
        let counter = 0;
        let name = baseName;
        while (usedNames.has(name)) {
            counter++;
            name = `${baseName}${counter}`;
        }
        return name;
    }

    /**
     * Insert a statement before another statement.
     */
    private insertStatementBefore(target: Statement, newStmt: Statement, context: ASTContext): void {
        const parent = target.parent;
        
        if (parent instanceof Block) {
            // Use solc-typed-ast's insertBefore method.
            parent.insertBefore(newStmt, target);
            newStmt.parent = parent;
            // Note: newStmt is already registered inside processIfStatement.
        }
        // Extend this for other parent types (if then/else, etc.) when needed.
    }

    /**
     * Collect variable names already used in the current scope.
     */
    private collectUsedNames(node: ASTNode, context: ASTContext): Set<string> {
        const names = new Set<string>();
        
        // Find the parent function.
        let current: ASTNode | undefined = node;
        while (current && !(current instanceof FunctionDefinition)) {
            current = current.parent;
        }
        
        if (current instanceof FunctionDefinition) {
            // Collect parameter variable names.
            for (const param of current.vParameters.vParameters) {
                names.add(param.name);
            }
            // Collect return variable names as well.
            for (const ret of current.vReturnParameters.vParameters) {
                if (ret.name) {
                    names.add(ret.name);
                }
            }
        }
        
        // Also collect names from VariableDeclaration nodes in the context.
        for (const n of context.nodes) {
            if (n instanceof VariableDeclaration && n.name) {
                names.add(n.name);
            }
        }
        
        return names;
    }
}
