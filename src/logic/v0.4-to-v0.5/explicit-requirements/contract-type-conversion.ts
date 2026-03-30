/**
 * Upgrader that rewrites explicit contract-type conversions to go through address.
 *
 * Starting in Solidity 0.5, direct conversions between unrelated contract types
 * are no longer allowed. When there is no inheritance relationship, the value
 * must first be converted to address.
 *
 * Example conversions:
 *   ContractA a = ContractA(contractB);
 *   -> ContractA a = ContractA(address(contractB));
 *
 *   ContractA(b).someFunction();
 *   -> ContractA(address(b)).someFunction();
 *
 * Note: conversions along an inheritance chain (to a base or ancestor type) do
 * not need rewriting, but the AST does not make full inheritance analysis easy.
 * As a practical rule, this upgrader inserts address() when converting to a
 * contract type and the argument is neither a contract type nor an address.
 */
import {
    ASTContext,
    ASTNode,
    FunctionCall,
    FunctionCallKind,
    Identifier,
    UserDefinedTypeName,
    SourceUnit,
    ContractDefinition,
    FunctionDefinition
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class ContractTypeConversionUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'ContractTypeConversionUpgrader';
    readonly description = 'Rewrite contract-type conversions to go through address()';

    // IDs of contracts that have a payable fallback.
    private payableFallbackContracts: Set<number> = new Set();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.payableFallbackContracts.clear();
        
        // Phase 0: detect contracts that have a payable fallback.
        this.detectPayableFallbackContracts(sourceUnit);
        
        // Phase 1: walk all FunctionCall nodes and process type conversions.
        this.walkTypeConversions(sourceUnit, context);
    }

    /**
     * Detect contracts with a payable fallback function, including inherited ones.
     */
    private detectPayableFallbackContracts(sourceUnit: ASTNode): void {
        // Step 1: detect contracts that define a payable fallback directly.
        const allContracts: ContractDefinition[] = [];
        this.collectPayableFallbackDirect(sourceUnit, allContracts);

        // Step 2: walk the inheritance chain and propagate the property from bases
        //         to derived contracts.
        for (const contract of allContracts) {
            if (this.payableFallbackContracts.has(contract.id)) continue;
            try {
                const bases = contract.vLinearizedBaseContracts;
                if (bases) {
                    for (const base of bases) {
                        if (base.id !== contract.id && this.payableFallbackContracts.has(base.id)) {
                            this.payableFallbackContracts.add(contract.id);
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
        * Walk all nodes and process TypeConversion calls.
     */
    private walkTypeConversions(node: ASTNode, context: ASTContext): void {
        if (node instanceof FunctionCall) {
            this.processNode(node, context);
        }
        for (const child of node.children) {
            this.walkTypeConversions(child, context);
        }
    }

    private processNode(node: FunctionCall, context: ASTContext): void {
        // Only handle type conversion calls.
        if (node.kind !== FunctionCallKind.TypeConversion) {
            return;
        }

        // Get the target type.
        const targetType = this.getTargetType(node);
        if (!targetType) {
            return;
        }

        // Check whether this converts to a contract type.
        if (!this.isContractType(targetType)) {
            return;
        }

        // Type conversions should have exactly one argument.
        if (node.vArguments.length !== 1) {
            return;
        }

        const arg = node.vArguments[0];

        // Skip if the argument is already wrapped with address(uint160(...)).
        if (this.isAddressUint160Conversion(arg)) {
            return;
        }

        // Check whether the argument is already wrapped with address().
        if (this.isAddressConversion(arg)) {
            // If the target contract has a payable fallback, upgrade address() to
            // address(uint160()).
            const targetContractId = this.getTargetContractId(node);
            if (targetContractId && this.payableFallbackContracts.has(targetContractId)) {
                this.upgradeAddressToAddressUint160(node, arg as FunctionCall, context);
            }
            return;
        }

        // Handle address-typed arguments.
        if (this.isAddressType(arg.typeString)) {
            // For payable-fallback targets, wrap with address(uint160(arg)).
            const targetContractId = this.getTargetContractId(node);
            if (targetContractId && this.payableFallbackContracts.has(targetContractId)) {
                this.wrapWithAddressUint160(node, arg, context);
            }
            // Skip plain address -> contract conversions for non-payable-fallback targets.
            return;
        }

        // Handle contract-typed arguments.
        if (this.isContractTypeString(arg.typeString)) {
            const targetContractId = this.getTargetContractId(node);
            if (targetContractId && this.payableFallbackContracts.has(targetContractId)) {
                // Payable-fallback target: wrap with address(uint160(address(arg))).
                this.wrapWithAddressUint160Address(node, arg, context);
            } else {
                // Normal case: wrap with address(arg).
                this.wrapWithAddress(node, arg, context);
            }
            return;
        }

        // Integer literals (int_const): ContractType(0) -> ContractType(address(0)).
        // Solidity 0.5 no longer allows direct int literal -> contract conversion.
        if (this.isIntLiteralType(arg.typeString)) {
            this.wrapWithAddress(node, arg, context);
            console.log(`[APPLIED] ContractTypeConversionUpgrader: wrapped integer literal with address()`);
        }
    }

    /**
     * Get the target contract ID from a FunctionCall.
     */
    private getTargetContractId(node: FunctionCall): number | undefined {
        const expr = node.vExpression;
        if (expr instanceof Identifier) {
            return expr.referencedDeclaration;
        }
        return undefined;
    }

    /**
    * Get the target type.
     */
    private getTargetType(node: FunctionCall): ASTNode | null {
        const expr = node.vExpression;
        
        // ElementaryTypeNameExpression (address, uint256, etc.)
        if ((expr as any).vType) {
            return (expr as any).vType;
        }
        
        // If the expression resolves to a user-defined contract type.
        if (expr instanceof Identifier) {
            // If the Identifier resolves to a contract definition.
            const refDecl = (expr as any).vReferencedDeclaration;
            if (refDecl && refDecl.constructor?.name === 'ContractDefinition') {
                return refDecl;
            }
        }

        // Fall back to typeString.
        if (node.vExpression.typeString) {
            return node.vExpression;
        }

        return null;
    }

    /**
     * Check whether the node represents a contract type.
     */
    private isContractType(node: ASTNode): boolean {
        // UserDefinedTypeName case.
        if (node instanceof UserDefinedTypeName) {
            // typeString uses the form "type(contract ...)".
            const typeStr = (node as any).typeString || '';
            return typeStr.includes('contract ') || typeStr.startsWith('contract ');
        }

        // Direct ContractDefinition reference.
        if (node.constructor?.name === 'ContractDefinition') {
            return true;
        }

        // Fall back to typeString.
        const typeStr = (node as any).typeString || '';
        return this.isContractTypeString(typeStr);
    }

    /**
     * Check whether a typeString describes a contract type.
     */
    private isContractTypeString(typeStr: string): boolean {
        if (!typeStr) return false;
        
        // "contract ContractName" form
        if (typeStr.startsWith('contract ')) return true;
        
        // "type(contract ContractName)" form
        if (typeStr.includes('type(contract ')) return true;

        // Include interfaces as well.
        if (typeStr.startsWith('interface ')) return true;
        if (typeStr.includes('type(interface ')) return true;

        return false;
    }

    /**
    * Check whether a typeString is an address type.
     */
    private isAddressType(typeStr: string): boolean {
        if (!typeStr) return false;
        return typeStr === 'address' || typeStr === 'address payable';
    }

    /**
    * Check whether a typeString is an integer literal type (int_const 0, int_const 123, etc.).
     */
    private isIntLiteralType(typeStr: string): boolean {
        if (!typeStr) return false;
        return typeStr.includes('int_const');
    }

    /**
    * Check whether the node is already wrapped with address().
     */
    private isAddressConversion(node: ASTNode): boolean {
        if (!(node instanceof FunctionCall)) {
            return false;
        }

        if (node.kind !== FunctionCallKind.TypeConversion) {
            return false;
        }

        const expr = node.vExpression;
        
        // address conversion via Identifier.
        if (expr instanceof Identifier && expr.name === 'address') {
            return true;
        }

        // typeString is "type(address)".
        if (expr.typeString === 'type(address)' || expr.typeString === 'type(address payable)') {
            return true;
        }

        return false;
    }

    /**
    * Check whether the node is already wrapped with address(uint160(...)).
     */
    private isAddressUint160Conversion(node: ASTNode): boolean {
        if (!(node instanceof FunctionCall)) return false;
        if (!this.isAddressConversion(node)) return false;

        const addrCall = node as FunctionCall;
        if (addrCall.vArguments.length !== 1) return false;

        const inner = addrCall.vArguments[0];
        if (!(inner instanceof FunctionCall)) return false;
        if (inner.kind !== FunctionCallKind.TypeConversion) return false;

        const innerExpr = inner.vExpression;
        if (innerExpr instanceof Identifier && innerExpr.name === 'uint160') {
            return true;
        }
        return false;
    }

    /**
    * Wrap the argument with address().
     */
    private wrapWithAddress(node: FunctionCall, arg: ASTNode, context: ASTContext): void {
        const addressCall = this.createAddressConversion(arg, context);
        
        if (addressCall) {
            node.vArguments[0] = addressCall;
            addressCall.parent = node;
        }
    }

    /**
    * Wrap the argument with address(uint160(arg)) for payable-fallback targets.
    *
    * In Solidity 0.5, address(uint160(x)) yields address payable and makes the
    * conversion to a contract with a payable fallback valid.
     */
    private wrapWithAddressUint160(node: FunctionCall, arg: ASTNode, context: ASTContext): void {
        try {
            let nextId = context.lastId + 1;

            // Create uint160(arg).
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
                [arg as any]
            );
            (arg as any).parent = uint160Call;
            uint160Identifier.parent = uint160Call;
            context.register(uint160Call);

            // Create address(uint160(arg)).
            const addressIdentifier = new Identifier(
                nextId++,
                arg.src || '0:0:0',
                'type(address)',
                undefined,
                'address',
                -1
            );
            context.register(addressIdentifier);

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

            node.vArguments[0] = addressCall;
            addressCall.parent = node;

            console.log(`[APPLIED] ContractTypeConversionUpgrader: wrapped with address(uint160()) for payable fallback handling`);
        } catch (e) {
            console.warn(`ContractTypeConversionUpgrader: Failed to create address(uint160()) wrapper: ${e}`);
        }
    }

    /**
     * Upgrade address(address(arg)) to address(uint160(address(arg))).
     * This changes an existing address() wrapper to go through uint160.
     */
    private upgradeAddressToAddressUint160(
        parentCall: FunctionCall, 
        existingAddressCall: FunctionCall, 
        context: ASTContext
    ): void {
        try {
            let nextId = context.lastId + 1;

            // Create uint160(address(arg)).
            const uint160Identifier = new Identifier(
                nextId++,
                existingAddressCall.src || '0:0:0',
                'type(uint160)',
                undefined,
                'uint160',
                -1
            );
            context.register(uint160Identifier);

            const uint160Call = new FunctionCall(
                nextId++,
                existingAddressCall.src || '0:0:0',
                'uint160',
                't_uint160',
                FunctionCallKind.TypeConversion,
                uint160Identifier,
                [existingAddressCall]
            );
            existingAddressCall.parent = uint160Call;
            uint160Identifier.parent = uint160Call;
            context.register(uint160Call);

            // Create address(uint160(address(arg))).
            const outerAddressIdentifier = new Identifier(
                nextId++,
                existingAddressCall.src || '0:0:0',
                'type(address)',
                undefined,
                'address',
                -1
            );
            context.register(outerAddressIdentifier);

            const outerAddressCall = new FunctionCall(
                nextId++,
                existingAddressCall.src || '0:0:0',
                'address',
                't_address_payable',
                FunctionCallKind.TypeConversion,
                outerAddressIdentifier,
                [uint160Call]
            );
            uint160Call.parent = outerAddressCall;
            outerAddressIdentifier.parent = outerAddressCall;
            context.register(outerAddressCall);

            parentCall.vArguments[0] = outerAddressCall;
            outerAddressCall.parent = parentCall;

            console.log(`[APPLIED] ContractTypeConversionUpgrader: upgraded address() -> address(uint160(address())) for payable fallback handling`);
        } catch (e) {
            console.warn(`ContractTypeConversionUpgrader: Failed to upgrade address() through uint160: ${e}`);
        }
    }

    /**
     * Wrap arg with address(uint160(address(arg))) for contract-typed arguments.
     */
    private wrapWithAddressUint160Address(node: FunctionCall, arg: ASTNode, context: ASTContext): void {
        try {
            let nextId = context.lastId + 1;

            // Create address(arg).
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

            // Create uint160(address(arg)).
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

            // Create address(uint160(address(arg))).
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

            node.vArguments[0] = outerAddressCall;
            outerAddressCall.parent = node;

            console.log(`[APPLIED] ContractTypeConversionUpgrader: wrapped with address(uint160(address())) for payable fallback handling`);
        } catch (e) {
            console.warn(`ContractTypeConversionUpgrader: Failed to create address(uint160(address())) wrapper: ${e}`);
        }
    }

    /**
     * Create the FunctionCall for address(expr).
     */
    private createAddressConversion(innerExpr: ASTNode, context: ASTContext): FunctionCall | null {
        try {
            let nextId = context.lastId + 1;

            const addressIdentifier = new Identifier(
                nextId++,
                innerExpr.src || '0:0:0',
                'type(address)',
                undefined,
                'address',
                -1
            );
            context.register(addressIdentifier);

            const addressConversion = new FunctionCall(
                nextId++,
                innerExpr.src || '0:0:0',
                'address',
                't_address',
                FunctionCallKind.TypeConversion,
                addressIdentifier,
                [innerExpr as any]
            );
            
            (innerExpr as any).parent = addressConversion;
            addressIdentifier.parent = addressConversion;
            
            context.register(addressConversion);
            
            return addressConversion;
        } catch (e) {
            console.warn(`ContractTypeConversionUpgrader: Failed to create address() wrapper: ${e}`);
            return null;
        }
    }
}
