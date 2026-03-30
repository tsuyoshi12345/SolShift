/**
 * Array push() return value upgrader
 * 
 * In Solidity 0.6.0 and later, push(value) on dynamic storage arrays no longer
 * returns the new length.
 * 
 * Transformation rules:
 * - uint length = array.push(value) → array.push(value); uint length = array.length;
 * - length = array.push(value) → array.push(value); length = array.length;
 * 
 * Example:
 *   // Before (0.5.x)
 *   function addValue(uint val) public {
 *       uint newLen = myArray.push(val);
 *   }
 *   
 *   // After (0.6.x)
 *   function addValue(uint val) public {
 *       myArray.push(val);
 *       uint newLen = myArray.length;
 *   }
 * 
 * Targets:
 * - array.push(...) used on the right-hand side of an assignment
 * - array.push(...) used as a variable declaration initializer
 * 
 * Reference: https://docs.soliditylang.org/en/v0.6.0/060-breaking-changes.html
 */
import {
    ASTNode,
    ASTContext,
    Assignment,
    VariableDeclarationStatement,
    FunctionCall,
    FunctionCallKind,
    MemberAccess,
    Identifier,
    ExpressionStatement,
    Expression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Check whether a FunctionCall is an array push() call.
 * 
 * Examples:
 * - myArray.push(value)
 * - this.data.push(item)
 * 
 * Example typeString:
 * - "function (uint256) returns (uint256)" (0.5.x push return type)
 */
function isArrayPushCall(node: FunctionCall): boolean {
    // Only handle regular function calls.
    if (node.kind !== FunctionCallKind.FunctionCall) {
        return false;
    }
    
    const expr = node.vExpression;
    
    // Must be a MemberAccess named 'push'.
    if (!(expr instanceof MemberAccess)) {
        return false;
    }
    
    if (expr.memberName !== 'push') {
        return false;
    }
    
    // Check whether the base expression is an array type.
    const baseExpr = expr.vExpression;
    const baseTypeString = baseExpr?.typeString || '';
    
    // Array types include "uint256[]", "address[] storage ref",
    // or "bytes32[] storage pointer". Only dynamic arrays are supported.
    if (!baseTypeString.includes('[]')) {
        return false;
    }
    
    // Exclude fixed-size arrays.
    if (/\[\d+\]/.test(baseTypeString)) {
        return false;
    }
    
    // Only storage arrays are relevant here.
    // Memory and calldata pushes are not used for return values.
    if (baseTypeString.includes('memory') || baseTypeString.includes('calldata')) {
        return false;
    }
    
    return true;
}

/**
 * Check whether the return value of push() is being used.
 * 
 * Usage cases:
 * - uint len = arr.push(val)  (VariableDeclarationStatement)
 * - len = arr.push(val)       (Assignment)
 * - return arr.push(val)      (Return)
 */
function isPushReturnValueUsed(node: FunctionCall): boolean {
    const parent = node.parent;
    
    if (!parent) {
        return false;
    }
    
    // Used as the right-hand side of an Assignment.
    if (parent instanceof Assignment && parent.vRightHandSide === node) {
        return true;
    }
    
    // Used as the initializer of a VariableDeclarationStatement.
    if (parent instanceof VariableDeclarationStatement && parent.vInitialValue === node) {
        return true;
    }
    
    // ExpressionStatement means the return value is ignored.
    if (parent instanceof ExpressionStatement) {
        return false;
    }
    
    return false;
}

/**
 * Get the array expression (the array part of array.push).
 */
function getArrayExpression(pushCall: FunctionCall): Expression | null {
    const expr = pushCall.vExpression;
    if (expr instanceof MemberAccess) {
        return expr.vExpression;
    }
    return null;
}

export class ArrayPushReturnUpgrader extends BaseASTUpgrader<FunctionCall> {
    readonly name = 'ArrayPushReturnUpgrader';
    readonly description = 'Convert uint len = array.push(val) into array.push(val); uint len = array.length;';

    isSupportedNode(node: ASTNode): node is FunctionCall {
        if (!(node instanceof FunctionCall)) {
            return false;
        }
        
        // Only handle array push() calls whose return value is used.
        return isArrayPushCall(node) && isPushReturnValueUsed(node);
    }

    process(node: FunctionCall, context: ASTContext): void {
        const parent = node.parent;
        
        if (!parent) {
            return;
        }
        
        const arrayExpr = getArrayExpression(node);
        if (!arrayExpr) {
            return;
        }
        
        // Assignment case.
        if (parent instanceof Assignment && parent.vRightHandSide === node) {
            this.processAssignment(parent, node, arrayExpr, context);
        }
        // VariableDeclarationStatement case.
        else if (parent instanceof VariableDeclarationStatement && parent.vInitialValue === node) {
            this.processVariableDeclaration(parent, node, arrayExpr, context);
        }
    }

    /**
     * Process an assignment: len = arr.push(val) → arr.push(val); len = arr.length;
     */
    private processAssignment(
        assignment: Assignment,
        pushCall: FunctionCall,
        arrayExpr: Expression,
        context: ASTContext
    ): void {
        try {
            // Replace the assignment RHS with array.length.
            this.replacePushWithLength(assignment, pushCall, arrayExpr, context);
            
        } catch (e) {
            console.warn(`ArrayPushReturnUpgrader: failed to convert assignment: ${e}`);
        }
    }

    /**
     * Process a variable declaration: uint len = arr.push(val) → arr.push(val); uint len = arr.length;
     */
    private processVariableDeclaration(
        varDecl: VariableDeclarationStatement,
        pushCall: FunctionCall,
        arrayExpr: Expression,
        context: ASTContext
    ): void {
        try {
            // Replace the initializer with array.length.
            this.replacePushWithLengthInVarDecl(varDecl, pushCall, arrayExpr, context);
            
        } catch (e) {
            console.warn(`ArrayPushReturnUpgrader: failed to convert variable declaration: ${e}`);
        }
    }

    /**
     * Replace the right-hand side of an Assignment with array.length.
     * 
     * Transformation: len = arr.push(val)
     *   ↓
     *   1. Insert push() as an ExpressionStatement in the parent block
     *   2. Replace the Assignment RHS with arr.length
     */
    private replacePushWithLength(
        assignment: Assignment,
        pushCall: FunctionCall,
        arrayExpr: Expression,
        context: ASTContext
    ): void {
        let nextId = (context as any).lastId + 1;
        
        // Create the array.length MemberAccess.
        const lengthAccess = this.createLengthAccess(arrayExpr, nextId, context);
        if (!lengthAccess) {
            return;
        }
        
          // Replace the assignment RHS.
        (assignment as any).vRightHandSide = lengthAccess;
        (lengthAccess as any).parent = assignment;
        
          // Update type information.
        (assignment as any).typeString = 'uint256';
        
          // Mark push() for extraction into a standalone ExpressionStatement.
          // The actual insertion must be handled at the parent-block level.
        this.markPushForExtraction(assignment, pushCall, context);
    }

    /**
      * Replace the initializer of a VariableDeclarationStatement with array.length.
     */
    private replacePushWithLengthInVarDecl(
        varDecl: VariableDeclarationStatement,
        pushCall: FunctionCall,
        arrayExpr: Expression,
        context: ASTContext
    ): void {
        let nextId = (context as any).lastId + 1;
        
        // Create the array.length MemberAccess.
        const lengthAccess = this.createLengthAccess(arrayExpr, nextId, context);
        if (!lengthAccess) {
            return;
        }
        
          // Replace the initializer.
        (varDecl as any).vInitialValue = lengthAccess;
        (lengthAccess as any).parent = varDecl;
        
          // Mark push() for standalone extraction.
        this.markPushForExtraction(varDecl, pushCall, context);
    }

    /**
      * Create the MemberAccess for array.length.
     */
    private createLengthAccess(
        arrayExpr: Expression,
        startId: number,
        context: ASTContext
    ): MemberAccess | null {
        try {
            // Clone the array expression.
            const clonedArray = this.cloneExpression(arrayExpr, startId, context);
            if (!clonedArray) {
                return null;
            }
            
            let nextId = startId + this.countNodes(arrayExpr) + 1;
            
            // Build array.length.
            // MemberAccess(id, src, typeString, typeIdentifier, expression, memberName, referencedDeclaration)
            const lengthAccess = new MemberAccess(
                nextId++,
                arrayExpr.src || '0:0:0',
                'uint256',       // typeString
                undefined,       // typeIdentifier
                clonedArray,     // expression
                'length',        // memberName
                -1               // referencedDeclaration
            );
            
            (clonedArray as any).parent = lengthAccess;
            
            context.register(lengthAccess);
            
            return lengthAccess;
        } catch (e) {
            console.warn(`ArrayPushReturnUpgrader: failed to create length access: ${e}`);
            return null;
        }
    }

    /**
     * Mark push() so it can be extracted later.
     * 
     * There is no simple AST API for inserting extra statements here, so this
     * uses an alternate approach:
     * - attach a custom property to the node containing the push() call
     * - handle it in a later pass or during code generation
     */
    private markPushForExtraction(
        parentNode: ASTNode,
        pushCall: FunctionCall,
        context: ASTContext
    ): void {
        // Mark using a custom property.
        // Later passes or a custom ASTWriter can consume this metadata.
        (parentNode as any).__prependedStatements = (parentNode as any).__prependedStatements || [];
        (parentNode as any).__prependedStatements.push({
            type: 'ExpressionStatement',
            expression: pushCall
        });
        
        // Also keep source-location metadata from pushCall.
        const arrayExpr = getArrayExpression(pushCall);
        if (arrayExpr) {
            // Store extraction metadata.
            (parentNode as any).__pushExtracted = {
                arrayExprSrc: arrayExpr.src,
                pushCallSrc: pushCall.src
            };
        }
    }

    /**
     * Clone an expression (simplified version).
     */
    private cloneExpression(expr: Expression, startId: number, context: ASTContext): Expression | null {
        try {
            if (expr instanceof Identifier) {
                // Identifier(id, src, typeString, typeIdentifier, name, referencedDeclaration)
                const clone = new Identifier(
                    startId,
                    expr.src || '0:0:0',
                    expr.typeString || '',
                    undefined,  // typeIdentifier
                    expr.name,
                    expr.referencedDeclaration
                );
                context.register(clone);
                return clone;
            } else if (expr instanceof MemberAccess) {
                const baseClone = this.cloneExpression(expr.vExpression, startId, context);
                if (!baseClone) return null;
                
                const nextId = startId + this.countNodes(expr.vExpression) + 1;
                // MemberAccess(id, src, typeString, typeIdentifier, expression, memberName, referencedDeclaration)
                const clone = new MemberAccess(
                    nextId,
                    expr.src || '0:0:0',
                    expr.typeString || '',
                    undefined,  // typeIdentifier
                    baseClone,
                    expr.memberName,
                    expr.referencedDeclaration
                );
                (baseClone as any).parent = clone;
                context.register(clone);
                return clone;
            }
            
            // For other expression types, return the original reference (simplified version).
            return expr;
        } catch (e) {
            return null;
        }
    }

    /**
     * Count nodes for ID allocation.
     */
    private countNodes(node: ASTNode): number {
        let count = 1;
        if ((node as any).children) {
            for (const child of (node as any).children) {
                count += this.countNodes(child);
            }
        }
        return count;
    }
}
