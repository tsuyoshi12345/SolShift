/**
 * Upgrader that fixes access to address members on contract types
 *
 * Starting in Solidity 0.5, contract types no longer expose address members.
 * As a result, values of contract type must be explicitly converted to address
 * before using address members such as transfer, send, or balance.
 *
 * Example transformations:
 *   c.transfer(amount)   -> address(c).transfer(amount)
 *   c.send(amount)       -> address(c).send(amount)
 *   c.balance            -> address(c).balance
 *   c.call(...)          -> address(c).call(...)
 *   c.delegatecall(...)  -> address(c).delegatecall(...)
 *   c.staticcall(...)    -> address(c).staticcall(...)
 */
import {
    ASTContext,
    ASTNode,
    MemberAccess,
    FunctionCall,
    Identifier,
    FunctionCallKind
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

// Set of address members.
const ADDRESS_MEMBERS = new Set([
    'transfer',
    'send',
    'balance',
    'call',
    'delegatecall',
    'staticcall',
    'code',
    'codehash'
]);

export class ContractAddressMemberUpgrader extends BaseASTUpgrader<MemberAccess> {
    readonly name = 'ContractAddressMemberUpgrader';
    readonly description = 'Route address-member access on contract types through address()';

    isSupportedNode(node: ASTNode): node is MemberAccess {
        return node instanceof MemberAccess;
    }

    process(node: MemberAccess, context: ASTContext): void {
        // Check whether this is access to an address member.
        if (!ADDRESS_MEMBERS.has(node.memberName)) {
            return;
        }

        // Get the target expression.
        const expr = node.vExpression;
        if (!expr) {
            return;
        }

        // Skip expressions already wrapped in address().
        if (this.isAddressConversion(expr)) {
            return;
        }

        // Check whether the target is a contract type.
        const exprType = expr.typeString || '';
        if (!this.isContractType(exprType)) {
            return;
        }

        // Distinguish transfer/send contract methods (for example ERC20) from address members.
        // ERC20.transfer(to, amount) has two arguments, while address.transfer(amount) has one.
        if (node.memberName === 'transfer' || node.memberName === 'send') {
            if (this.isContractMethodCall(node)) {
                // Skip contract-method calls such as ERC20 methods.
                console.log(`[ContractAddressMember] Skipped: ${exprType}.${node.memberName}() is a contract method`);
                return;
            }
        }

        // Distinguish a contract method named balance from the address.balance property.
        // address.balance is a property with no arguments, while contract.balance(...) is a method call.
        if (node.memberName === 'balance') {
            if (this.isUsedAsFunctionCall(node)) {
                console.log(`[ContractAddressMember] Skipped: ${exprType}.${node.memberName}() is a contract method`);
                return;
            }
        }

        // Wrap the expression with address(expr).
        this.wrapWithAddress(node, expr, context);
    }

    /**
     * Determine whether a MemberAccess is being used as a contract method call.
     * If the parent is a FunctionCall with two or more arguments, it is likely an ERC20-style method.
     */
    private isContractMethodCall(node: MemberAccess): boolean {
        const parent = node.parent;
        
        // Cannot determine this unless the parent is a FunctionCall.
        if (!(parent instanceof FunctionCall)) {
            return false;
        }
        
        // Check whether this MemberAccess is the callee of the FunctionCall.
        if (parent.vExpression !== node) {
            return false;
        }
        
        // Check the number of arguments.
        // address.transfer(amount) has one argument.
        // ERC20.transfer(to, amount) has two.
        const argCount = parent.vArguments.length;
        
        if (node.memberName === 'transfer') {
            // transfer: two args means an ERC20-style method, one arg means ETH transfer.
            return argCount >= 2;
        }
        
        if (node.memberName === 'send') {
            // send: two args means a contract method, one arg means ETH transfer.
            return argCount >= 2;
        }
        
        return false;
    }

    /**
     * Determine whether the MemberAccess is used as the target of a function call.
     * If the parent is a FunctionCall and this MemberAccess is its vExpression,
     * it is being used as a method call rather than an address property.
     */
    private isUsedAsFunctionCall(node: MemberAccess): boolean {
        const parent = node.parent;
        if (!(parent instanceof FunctionCall)) {
            return false;
        }
        // Check whether this MemberAccess is the callee of the FunctionCall.
        return parent.vExpression === node;
    }

    /**
     * Check whether a typeString represents a contract type.
     */
    private isContractType(typeStr: string): boolean {
        if (!typeStr) return false;
        
        // "contract ContractName" form.
        if (typeStr.startsWith('contract ')) return true;
        
        // "interface InterfaceName" form.
        if (typeStr.startsWith('interface ')) return true;

        // "library LibraryName" form.
        if (typeStr.startsWith('library ')) return true;

        return false;
    }

    /**
     * Check whether a node is already wrapped in address().
     */
    private isAddressConversion(node: ASTNode): boolean {
        if (!(node instanceof FunctionCall)) {
            return false;
        }

        if (node.kind !== FunctionCallKind.TypeConversion) {
            return false;
        }

        const expr = node.vExpression;
        
        // Type conversion to address via Identifier.
        if (expr instanceof Identifier && expr.name === 'address') {
            return true;
        }

        // Cases where typeString is "type(address)".
        if (expr.typeString === 'type(address)' || expr.typeString === 'type(address payable)') {
            return true;
        }

        return false;
    }

    /**
     * Wrap the vExpression of the MemberAccess with address().
     */
    private wrapWithAddress(node: MemberAccess, expr: ASTNode, context: ASTContext): void {
        const addressCall = this.createAddressConversion(expr, context);
        
        if (addressCall) {
            // Replace the MemberAccess target with address(expr).
            (node as any).vExpression = addressCall;
            addressCall.parent = node;
        }
    }

    /**
     * Create a FunctionCall representing address(expr).
     */
    private createAddressConversion(innerExpr: ASTNode, context: ASTContext): FunctionCall | null {
        try {
            let nextId = context.lastId + 1;

            // Create the address identifier.
            const addressIdentifier = new Identifier(
                nextId++,
                innerExpr.src || '0:0:0',
                'type(address)',
                undefined,  // typeIdentifier
                'address',
                -1  // Built-in.
            );
            context.register(addressIdentifier);

            // Create the type-conversion FunctionCall to address.
            const addressConversion = new FunctionCall(
                nextId++,
                innerExpr.src || '0:0:0',
                'address',  // typeString
                't_address',
                FunctionCallKind.TypeConversion,
                addressIdentifier,
                [innerExpr as any]
            );
            
            // Update parent pointers for the wrapped expression.
            (innerExpr as any).parent = addressConversion;
            addressIdentifier.parent = addressConversion;
            
            context.register(addressConversion);
            
            return addressConversion;
        } catch (e) {
            console.warn(`ContractAddressMemberUpgrader: failed to create address() wrapper: ${e}`);
            return null;
        }
    }
}
