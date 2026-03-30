/**
 * External function-to-address conversion upgrader
 * 
 * In Solidity 0.6.0 and later, explicit conversions from external function
 * types to address are no longer allowed. Instead, external function types
 * expose the `.address` member.
 * 
 * Transformation rule:
 * - address(externalFunction) → externalFunction.address
 * 
 * Example:
 *   // Before (0.5.x)
 *   contract C {
 *       function(uint) external returns(uint) externalFunc;
 *       
 *       function getAddress() public view returns (address) {
 *           return address(externalFunc);
 *       }
 *   }
 *   
 *   // After (0.6.x)
 *   contract C {
 *       function(uint) external returns(uint) externalFunc;
 *       
 *       function getAddress() public view returns (address) {
 *           return externalFunc.address;
 *       }
 *   }
 * 
 * Targets:
 * - address() calls whose argument typeString matches "function (...) external ..."
 * - address() applied to external-function-type variables
 * 
 * Reference: https://docs.soliditylang.org/en/v0.6.0/060-breaking-changes.html
 */
import {
    ASTNode,
    ASTContext,
    FunctionCall,
    FunctionCallKind,
    MemberAccess,
    Identifier,
    Expression
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Check whether a typeString represents an external function type.
 * 
 * Examples of external function types:
 * - "function (uint256) external"
 * - "function (address,uint256) external returns (bool)"
 * - "function () external view returns (uint256)"
 * - "function (uint256) external payable"
 */
function isExternalFunctionType(typeString: string | undefined): boolean {
    if (!typeString) return false;
    
    // Must start with "function" and contain "external".
    if (!typeString.startsWith('function ') && !typeString.startsWith('function(')) {
        return false;
    }
    
    // Check whether "external" appears as a standalone word.
    const hasExternal = /\bexternal\b/.test(typeString);
    
    return hasExternal;
}

/**
 * Check whether the node is an address() type conversion call.
 */
function isAddressTypeConversion(node: FunctionCall): boolean {
    if (node.kind !== FunctionCallKind.TypeConversion) {
        return false;
    }
    
    const expr = node.vExpression;
    
    // Identifier named 'address'.
    if (expr instanceof Identifier && expr.name === 'address') {
        return true;
    }
    
    // typeString is "type(address)" or "type(address payable)".
    const exprTypeString = expr.typeString || '';
    if (exprTypeString === 'type(address)' || exprTypeString === 'type(address payable)') {
        return true;
    }
    
    return false;
}

export class ExternalFunctionAddressUpgrader extends BaseASTUpgrader<FunctionCall> {
    readonly name = 'ExternalFunctionAddressUpgrader';
    readonly description = 'Convert address(externalFunc) to externalFunc.address';

    isSupportedNode(node: ASTNode): node is FunctionCall {
        return node instanceof FunctionCall;
    }

    process(node: FunctionCall, context: ASTContext): void {
        // Only handle address() type conversion calls.
        if (!isAddressTypeConversion(node)) {
            return;
        }

        // Must have exactly one argument.
        if (node.vArguments.length !== 1) {
            return;
        }

        const arg = node.vArguments[0];
        
        // Check whether the argument is an external function type.
        if (!isExternalFunctionType(arg.typeString)) {
            return;
        }

        // Convert address(func) → func.address.
        this.convertToMemberAccess(node, arg as Expression, context);
    }

    /**
     * Convert a FunctionCall node (address(func)) into a MemberAccess node
     * (func.address).
     * 
     * This performs an in-place conversion by changing the node type from
     * FunctionCall to MemberAccess.
     */
    private convertToMemberAccess(node: FunctionCall, funcExpr: Expression, context: ASTContext): void {
        try {
            // Save the original parent.
            const originalParent = node.parent;
            
            // Change the node prototype to MemberAccess.
            Object.setPrototypeOf(node, MemberAccess.prototype);
            
            // Treat the node as MemberAccess.
            const memberAccess = node as unknown as MemberAccess;
            
            // Set properties to match the MemberAccess structure.
            (memberAccess as any).memberName = 'address';
            (memberAccess as any).vExpression = funcExpr;
            (memberAccess as any).referencedDeclaration = undefined;
            
            // Update type information.
            (memberAccess as any).typeDescriptions = {
                typeIdentifier: 't_address',
                typeString: 'address'
            };
            (memberAccess as any).typeString = 'address';
            
            // Remove FunctionCall-specific properties.
            delete (memberAccess as any).kind;
            delete (memberAccess as any).vArguments;
            delete (memberAccess as any).vExpression;
            delete (memberAccess as any).names;
            delete (memberAccess as any).tryCall;
            
            // Restore vExpression in the correct MemberAccess shape.
            (memberAccess as any).vExpression = funcExpr;
            
            // Update parent-child relationships.
            (funcExpr as any).parent = memberAccess;
            (memberAccess as any).parent = originalParent;
            
            // Update nodeType.
            (memberAccess as any).nodeType = 'MemberAccess';
            
        } catch (e) {
            console.warn(`ExternalFunctionAddressUpgrader: conversion failed: ${e}`);
        }
    }
}
