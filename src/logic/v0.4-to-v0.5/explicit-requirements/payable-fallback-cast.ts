/**
 * PayableFallbackCastUpgrader
 *
 * In Solidity 0.5, explicit conversion to a contract with a payable fallback is
 * only allowed from address payable. A direct conversion from a non-payable
 * address causes an error.
 *
 * However, Solidity 0.5 does not support payable(), so the only workaround is
 * to route the conversion through address(uint160(...)).
 *
 * Example error:
 *   TypeError: Explicit type conversion not allowed from non-payable "address"
 *   to "contract MiniMeToken", which has a payable fallback function.
 *
 * Example conversions:
 *   MiniMeToken(_parentToken)
 *   -> MiniMeToken(address(uint160(_parentToken)))
 *
 *   Token token = Token(addr);  // Token has a payable fallback
 *   -> Token token = Token(address(uint160(addr)));
 *
 * It also covers implicit conversion errors when an address value is used where
 * address payable is expected.
 *
 * Example error:
 *   TypeError: Type address is not implicitly convertible to expected type address payable.
 *
 * Example conversion:
 *   address payable owner = someAddressReturningFunc();
 *   -> Propagate address payable to the source function return type when possible
 *      (handled by AddressPayableUpgrader)
 *   -> If propagation is not possible, cast with address(uint160(...))
 *
 * Notes:
 *   - Run this upgrader after AddressPayableUpgrader and contractTypeConversion
 *   - AddressPayableUpgrader handles payable propagation at the variable
 *     declaration level, while this upgrader inserts casts at the expression level
 *   - payable() is only available from 0.6 onward and cannot be used here
 *   - address(uint160(x)) is the only 0.5-compatible route to address payable
 */
import {
    ASTContext,
    ASTNode,
    SourceUnit,
    FunctionCall,
    FunctionCallKind,
    Identifier,
    MemberAccess,
    ContractDefinition,
    FunctionDefinition,
    ElementaryTypeNameExpression,
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class PayableFallbackCastUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'PayableFallbackCastUpgrader';
    readonly description = 'Rewrite casts to payable-fallback contracts through address(uint160())';

    // IDs of contracts that have a payable fallback.
    private payableFallbackContracts: Set<number> = new Set();
    // Contract names that have a payable fallback.
    private payableFallbackContractNames: Set<string> = new Set();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.payableFallbackContracts.clear();
        this.payableFallbackContractNames.clear();

        // Phase 1: detect contracts that have a payable fallback.
        this.detectPayableFallbackContracts(sourceUnit);

        if (this.payableFallbackContracts.size === 0) {
            return;
        }

        console.log(
            `[PayableFallbackCast] Detected contracts with payable fallback: ` +
            `${Array.from(this.payableFallbackContractNames).join(', ')}`
        );

        // Phase 2: scan casts to payable-fallback contracts and wrap the argument.
        this.wrapPayableFallbackCasts(sourceUnit, context);
    }

    /**
     * Phase 1: detect contracts with a payable fallback function, including inherited ones.
     */
    private detectPayableFallbackContracts(sourceUnit: ASTNode): void {
        // Step 1: detect contracts that define a payable fallback directly.
        const allContracts: ContractDefinition[] = [];
        this.collectPayableFallbackDirect(sourceUnit, allContracts);

        // Step 2: propagate through the inheritance chain when a base contract
        //         has a payable fallback.
        for (const contract of allContracts) {
            if (this.payableFallbackContracts.has(contract.id)) continue;
            try {
                const bases = contract.vLinearizedBaseContracts;
                if (bases) {
                    for (const base of bases) {
                        if (base.id !== contract.id && this.payableFallbackContracts.has(base.id)) {
                            this.payableFallbackContracts.add(contract.id);
                            this.payableFallbackContractNames.add(contract.name);
                            break;
                        }
                    }
                }
            } catch {
                // Skip if vLinearizedBaseContracts cannot be resolved.
            }
        }
    }

    private collectPayableFallbackDirect(node: ASTNode, allContracts: ContractDefinition[]): void {
        if (node instanceof ContractDefinition) {
            allContracts.push(node);
            for (const child of node.children) {
                if (child instanceof FunctionDefinition) {
                    const isFallback = child.name === '' ||
                        (child as any).kind === 'fallback';
                    const isPayable = (child as any).stateMutability === 'payable';
                    if (isFallback && isPayable) {
                        this.payableFallbackContracts.add(node.id);
                        this.payableFallbackContractNames.add(node.name);
                        break;
                    }
                }
            }
        }
        for (const child of node.children) {
            this.collectPayableFallbackDirect(child, allContracts);
        }
    }

    /**
        * Phase 2: scan type conversions to payable-fallback contracts.
        *
        * Pattern: ContractType(arg) where ContractType has a payable fallback
        *   - If arg is address (non-payable), wrap with address(uint160(arg))
        *   - If arg is already wrapped as address(uint160(...)), skip it
        *   - If arg is address payable, skip it because the conversion is valid
        *   - If arg is a contract type, wrap with address(uint160(address(arg)))
        *     assuming contractTypeConversion already inserted address()
     */
    private wrapPayableFallbackCasts(node: ASTNode, context: ASTContext): void {
        if (node instanceof FunctionCall) {
            if (node.kind === FunctionCallKind.TypeConversion) {
                this.processTypeConversion(node, context);
            }
        }

        for (const child of node.children) {
            this.wrapPayableFallbackCasts(child, context);
        }
    }

    /**
     * Process a single type conversion.
     */
    private processTypeConversion(node: FunctionCall, context: ASTContext): void {
        const calledExpr = node.vExpression;
        
        // Check whether the conversion target is a contract.
        let targetContractId: number | undefined;
        let targetName: string | undefined;

        if (calledExpr instanceof Identifier) {
            targetContractId = calledExpr.referencedDeclaration;
            targetName = calledExpr.name;
        }

        // Skip conversions that do not target a payable-fallback contract.
        if (!targetContractId || !this.payableFallbackContracts.has(targetContractId)) {
            return;
        }

        if (node.vArguments.length !== 1) {
            return;
        }

        const arg = node.vArguments[0];

        // Skip if the argument is already wrapped with address(uint160(...)).
        if (this.isAddressUint160Wrapped(arg)) {
            return;
        }

        // Inspect the argument type.
        const argTypeStr = arg.typeString || '';

        // address payable can already be converted directly in Solidity 0.5.
        if (argTypeStr === 'address payable') {
            return;
        }

        // For non-payable address, wrap with address(uint160(arg)).
        if (argTypeStr === 'address') {
            this.wrapWithAddressUint160(node, arg, context);
            console.log(
                `[APPLIED] PayableFallbackCastUpgrader: ${targetName}(address) → ` +
                `${targetName}(address(uint160(address))) - handled payable fallback`
            );
            return;
        }

        // If address() was already added by contractTypeConversion,
        // rewrite address(contract) to address(uint160(address(contract))).
        if (arg instanceof FunctionCall && this.isAddressConversion(arg)) {
            this.wrapWithAddressUint160(node, arg, context);
            console.log(
                `[APPLIED] PayableFallbackCastUpgrader: ${targetName}(address(...)) → ` +
                `${targetName}(address(uint160(address(...)))) - handled payable fallback`
            );
            return;
        }

        // For contract types, wrap with address(uint160(address(arg))).
        if (argTypeStr.startsWith('contract ') || argTypeStr.startsWith('interface ')) {
            this.wrapWithAddressUint160Address(node, arg, context);
            console.log(
                `[APPLIED] PayableFallbackCastUpgrader: ${targetName}(contract) → ` +
                `${targetName}(address(uint160(address(contract)))) - handled payable fallback`
            );
            return;
        }

        // For other types such as uint160, try address(uint160(arg)) as a fallback.
        // In practice this is usually address or a contract type, but keep this path just in case.
        if (argTypeStr.includes('int') || argTypeStr.includes('bytes')) {
            this.wrapWithAddressUint160(node, arg, context);
            console.log(
                `[APPLIED] PayableFallbackCastUpgrader: ${targetName}(${argTypeStr}) → ` +
                `${targetName}(address(uint160(...))) - handled payable fallback`
            );
        }
    }

    /**
     * Check whether the argument is already wrapped with address(uint160(...)).
     */
    private isAddressUint160Wrapped(node: ASTNode): boolean {
        if (!(node instanceof FunctionCall)) return false;
        if (node.kind !== FunctionCallKind.TypeConversion) return false;

        // Check for address(...).
        if (!this.isAddressConversion(node)) return false;

        // Check whether the inner expression is uint160(...).
        if (node.vArguments.length !== 1) return false;
        const inner = node.vArguments[0];
        if (!(inner instanceof FunctionCall)) return false;
        if (inner.kind !== FunctionCallKind.TypeConversion) return false;

        const innerExpr = inner.vExpression;
        if (innerExpr instanceof ElementaryTypeNameExpression) {
            const typeName = typeof innerExpr.typeName === 'string'
                ? innerExpr.typeName
                : innerExpr.typeName.name;
            return typeName === 'uint160';
        }
        if (innerExpr instanceof Identifier && innerExpr.name === 'uint160') {
            return true;
        }
        return false;
    }

    /**
        * Check whether the node is an address() conversion.
     */
    private isAddressConversion(node: FunctionCall): boolean {
        if (node.kind !== FunctionCallKind.TypeConversion) return false;

        const expr = node.vExpression;
        if (expr instanceof Identifier && expr.name === 'address') {
            return true;
        }
        if (expr.typeString === 'type(address)' || expr.typeString === 'type(address payable)') {
            return true;
        }
        return false;
    }

    /**
        * Wrap arg with address(uint160(arg)) and replace the parent conversion argument.
        *
        * Conversion: ContractType(arg) -> ContractType(address(uint160(arg)))
     */
    private wrapWithAddressUint160(
        parentCall: FunctionCall,
        arg: ASTNode,
        context: ASTContext
    ): void {
        try {
            let nextId = context.lastId + 1;

            // Create the Identifier node for uint160.
            const uint160Identifier = new Identifier(
                nextId++,
                arg.src || '0:0:0',
                'type(uint160)',
                undefined,
                'uint160',
                -1
            );
            context.register(uint160Identifier);

            // Create the FunctionCall for uint160(arg).
            const uint160Call = new FunctionCall(
                nextId++,
                arg.src || '0:0:0',
                'uint160',
                't_uint160',
                FunctionCallKind.TypeConversion,
                uint160Identifier,
                [arg as any]
            );
            (arg as any).parent = uint160Call;
            uint160Identifier.parent = uint160Call;
            context.register(uint160Call);

            // Create the Identifier node for address.
            const addressIdentifier = new Identifier(
                nextId++,
                arg.src || '0:0:0',
                'type(address)',
                undefined,
                'address',
                -1
            );
            context.register(addressIdentifier);

            // Create the FunctionCall for address(uint160(arg)).
            const addressCall = new FunctionCall(
                nextId++,
                arg.src || '0:0:0',
                'address',
                't_address_payable',
                FunctionCallKind.TypeConversion,
                addressIdentifier,
                [uint160Call]
            );
            uint160Call.parent = addressCall;
            addressIdentifier.parent = addressCall;
            context.register(addressCall);

            // Replace the parent argument.
            parentCall.vArguments[0] = addressCall;
            addressCall.parent = parentCall;
        } catch (e) {
            console.warn(
                `PayableFallbackCastUpgrader: Failed to build address(uint160()) wrapper: ${e}`
            );
        }
    }

    /**
     * Wrap arg with address(uint160(address(arg))) for contract-typed inputs.
     *
     * Conversion: ContractType(contractArg) -> ContractType(address(uint160(address(contractArg))))
     */
    private wrapWithAddressUint160Address(
        parentCall: FunctionCall,
        arg: ASTNode,
        context: ASTContext
    ): void {
        try {
            let nextId = context.lastId + 1;

            // First create address(arg).
            const innerAddressIdentifier = new Identifier(
                nextId++,
                arg.src || '0:0:0',
                'type(address)',
                undefined,
                'address',
                -1
            );
            context.register(innerAddressIdentifier);

            const innerAddressCall = new FunctionCall(
                nextId++,
                arg.src || '0:0:0',
                'address',
                't_address',
                FunctionCallKind.TypeConversion,
                innerAddressIdentifier,
                [arg as any]
            );
            (arg as any).parent = innerAddressCall;
            innerAddressIdentifier.parent = innerAddressCall;
            context.register(innerAddressCall);

            // Then create uint160(address(arg)).
            const uint160Identifier = new Identifier(
                nextId++,
                arg.src || '0:0:0',
                'type(uint160)',
                undefined,
                'uint160',
                -1
            );
            context.register(uint160Identifier);

            const uint160Call = new FunctionCall(
                nextId++,
                arg.src || '0:0:0',
                'uint160',
                't_uint160',
                FunctionCallKind.TypeConversion,
                uint160Identifier,
                [innerAddressCall]
            );
            innerAddressCall.parent = uint160Call;
            uint160Identifier.parent = uint160Call;
            context.register(uint160Call);

            // Finally create address(uint160(address(arg))).
            const outerAddressIdentifier = new Identifier(
                nextId++,
                arg.src || '0:0:0',
                'type(address)',
                undefined,
                'address',
                -1
            );
            context.register(outerAddressIdentifier);

            const outerAddressCall = new FunctionCall(
                nextId++,
                arg.src || '0:0:0',
                'address',
                't_address_payable',
                FunctionCallKind.TypeConversion,
                outerAddressIdentifier,
                [uint160Call]
            );
            uint160Call.parent = outerAddressCall;
            outerAddressIdentifier.parent = outerAddressCall;
            context.register(outerAddressCall);

            // Replace the parent argument.
            parentCall.vArguments[0] = outerAddressCall;
            outerAddressCall.parent = parentCall;
        } catch (e) {
            console.warn(
                `PayableFallbackCastUpgrader: Failed to build address(uint160(address())) wrapper: ${e}`
            );
        }
    }
}
