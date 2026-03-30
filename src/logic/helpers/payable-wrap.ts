/**
 * Common helper functions for payable() wrapping
 * 
 * Modifies the AST node structure to wrap an expression with payable().
 * This ensures that ASTWriter can generate source code correctly from the node structure.
 * 
 * Conversion examples:
 *   msg.sender → payable(msg.sender)
 *   tx.origin → payable(tx.origin)
 *   address(this) → payable(address(this))
 *   0x1234... → payable(0x1234...)
 */

import {
    ASTNode,
    ASTContext,
    Expression,
    FunctionCall,
    FunctionCallKind,
    ElementaryTypeNameExpression
} from 'solc-typed-ast';

/**
 * Replaces a child node within a parent with a new node
 * 
 * @param parent Parent node
 * @param oldChild Child node to replace
 * @param newChild Replacement child node
 * @returns Whether the replacement succeeded
 */
export function replaceChildInParent(parent: ASTNode, oldChild: ASTNode, newChild: ASTNode): boolean {
    // Inspect properties enumerable via Object.keys()
    // Also inspect prototype-chain getters/setters (vExpression, vArguments, etc.)
    const ownKeys = Object.keys(parent);
    const protoKeys: string[] = [];
    
    // Collect property names with setters on the prototype chain
    let proto = Object.getPrototypeOf(parent);
    while (proto && proto !== Object.prototype) {
        for (const key of Object.getOwnPropertyNames(proto)) {
            const desc = Object.getOwnPropertyDescriptor(proto, key);
            // Only target properties with setters (getter-only properties are not writable)
            if (desc && desc.set && !ownKeys.includes(key) && !protoKeys.includes(key)) {
                protoKeys.push(key);
            }
        }
        proto = Object.getPrototypeOf(proto);
    }
    
    const allKeys = [...ownKeys, ...protoKeys];
    
    for (const key of allKeys) {
        // Skip private properties and methods
        if (key.startsWith('_')) continue;
        
        let value: any;
        try {
            value = (parent as any)[key];
        } catch {
            continue;
        }
        
        // Direct child node case
        if (value === oldChild) {
            (parent as any)[key] = newChild;
            return true;
        }
        
        // Array element case
        if (Array.isArray(value)) {
            const index = value.indexOf(oldChild);
            if (index !== -1) {
                value[index] = newChild;
                return true;
            }
        }
    }
    
    return false;
}

/**
 * Creates a FunctionCall node that wraps an expression with payable()
 * 
 * Before: Expression (e.g. MemberAccess for msg.sender)
 * After: FunctionCall {
 *           vExpression: ElementaryTypeNameExpression { typeName: 'payable' },
 *           vArguments: [Expression]
 *         }
 * 
 * @param innerExpr Expression to wrap
 * @param context AST context
 * @returns A FunctionCall node wrapped with payable()
 */
export function wrapWithPayable(innerExpr: Expression, context: ASTContext): FunctionCall {
    // Get new node IDs
    let nextId = context.lastId + 1;
    
    // 1. Create ElementaryTypeNameExpression (represents the payable type)
    const payableTypeExpr = new ElementaryTypeNameExpression(
        nextId++,
        innerExpr.src || '0:0:0',
        'type(address payable)',      // typeString
        'type(address payable)',      // typeDescriptions (raw)
        'payable'                     // typeName
    );
    
    // Register in context
    payableTypeExpr.context = context;
    
    // 2. Create FunctionCall (type-conversion call)
    const payableCall = new FunctionCall(
        nextId++,
        innerExpr.src || '0:0:0',
        'address payable',            // typeString (result type)
        't_address_payable',          // typeDescriptions (raw)
        FunctionCallKind.TypeConversion,
        payableTypeExpr,              // vExpression
        [innerExpr]                   // vArguments
    );
    
    // Register in context
    payableCall.context = context;
    
    // 3. Set parent-child relationships
    payableTypeExpr.parent = payableCall;
    
    // Update innerExpr parent (from the original parent to payableCall)
    const originalParent = innerExpr.parent;
    innerExpr.parent = payableCall;
    
    // Set payableCall parent to the original parent of innerExpr
    payableCall.parent = originalParent;
    
    return payableCall;
}

/**
 * Wraps an expression with payable() and replaces it within the parent node
 * 
 * @param expr Expression to wrap
 * @param context AST context
 * @returns Whether the operation succeeded
 */
export function wrapExpressionWithPayable(expr: Expression, context: ASTContext): boolean {
    const parent = expr.parent;
    if (!parent) {
        console.warn('[payable-wrap] Expression has no parent, cannot wrap');
        return false;
    }
    
    // Create a FunctionCall wrapped with payable()
    const payableCall = wrapWithPayable(expr, context);
    
    // Replace it inside the parent node
    const replaced = replaceChildInParent(parent, expr, payableCall);
    
    if (!replaced) {
        console.warn('[payable-wrap] Failed to replace expression in parent');
        return false;
    }
    
    return true;
}

/**
 * Checks whether an expression is already wrapped with payable()
 * 
 * @param expr Expression to check
 * @returns true if it is already wrapped
 */
export function isAlreadyWrappedWithPayable(expr: Expression): boolean {
    const parent = expr.parent;
    
    if (!parent) return false;
    
    // Check whether the parent is a FunctionCall whose vExpression is a payable ElementaryTypeNameExpression
    if (parent.type === 'FunctionCall') {
        const funcCall = parent as FunctionCall;
        const funcExpr = funcCall.vExpression;
        
        if (funcExpr && funcExpr.type === 'ElementaryTypeNameExpression') {
            const typeExpr = funcExpr as ElementaryTypeNameExpression;
            // Check whether typeName is 'payable'
            if ((typeExpr as any).typeName === 'payable') {
                return true;
            }
        }
    }
    
    return false;
}

/**
 * Checks whether a FunctionCall is a payable() call
 * 
 * @param funcCall FunctionCall to check
 * @returns true if it is a payable() call
 */
export function isPayableCall(funcCall: FunctionCall): boolean {
    const funcExpr = funcCall.vExpression;
    
    if (!funcExpr || funcExpr.type !== 'ElementaryTypeNameExpression') {
        return false;
    }
    
    const typeExpr = funcExpr as ElementaryTypeNameExpression;
    return (typeExpr as any).typeName === 'payable';
}
