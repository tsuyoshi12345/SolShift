/**
 * AddressPayableUpgrader
 *
 * In Solidity 0.5, functions that transfer Ether require address payable.
 * However, because the payable() cast was introduced only in 0.6,
 * the 0.4→0.5 upgrade changes the variable declaration itself to address payable.
 *
 * Target methods and requirements:
 *   - transfer()     : always requires address payable
 *   - send()         : always requires address payable
 *   - selfdestruct() : always requires address payable
 *   - call.value()   : requires address payable when value is specified
 *   - call()         : not required without value
 *
 * Transformation examples:
 *   address public owner;           → address payable public owner;
 *   function foo(address recipient) → function foo(address payable recipient)
 *
 * Notes:
 *   - msg.sender is address payable in 0.5, so no conversion is needed
 *   - address(this) is address (non-payable) in 0.5, but it is not a variable declaration, so it is out of scope
 */
import {
    ASTContext,
    ASTNode,
    SourceUnit,
    FunctionCall,
    FunctionCallKind,
    Identifier,
    MemberAccess,
    VariableDeclaration,
    ElementaryTypeName,
    Assignment,
    IndexAccess,
    ArrayTypeName,
    FunctionDefinition,
    VariableDeclarationStatement,
    ContractDefinition,
    Return,
    Conditional,
    ModifierInvocation,
    StructDefinition,
    InheritanceSpecifier,
    Mapping
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

/**
 * Track variables that must be converted to payable.
 */
interface PayableRequiredVariable {
    /** Referenced variable ID. */
    referencedDeclaration: number;
    /** Usage site, for debugging. */
    usageType: 'selfdestruct' | 'transfer' | 'send' | 'call.value';
}

export class AddressPayableUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'AddressPayableUpgrader';
    readonly description = 'Convert variables used in selfdestruct/transfer/send/call.value to address payable';

    // IDs of variables that must be converted to payable.
    private payableRequiredVars: Map<number, PayableRequiredVariable> = new Map();
    // IDs of variables that have already been converted.
    private convertedVars: Set<number> = new Set();
    // Variable declaration ID → VariableDeclaration map for type lookups.
    private varDeclMap: Map<number, VariableDeclaration> = new Map();
    // Function definition ID → FunctionDefinition map for return-type propagation.
    private functionMap: Map<number, FunctionDefinition> = new Map();
    // Contract definition ID → ContractDefinition map for constructor lookup.
    private contractMap: Map<number, ContractDefinition> = new Map();
    // IDs of contracts that have a payable fallback function.
    private payableFallbackContracts: Set<number> = new Set();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, context: ASTContext): void {
        this.payableRequiredVars.clear();
        this.convertedVars.clear();
        this.structMembersToConvert.clear();
        this.varDeclMap.clear();
        this.functionMap.clear();
        this.contractMap.clear();
        this.payableFallbackContracts.clear();

        // Phase 0: Build supporting maps.
        this.buildVarDeclMap(sourceUnit);
        this.collectFunctionDefinitions(sourceUnit, this.functionMap);
        this.collectContractDefinitions(sourceUnit);
        this.collectAlreadyPayableVariables(sourceUnit);

        // Phase 0.5: Detect payable fallback contracts and track type-conversion arguments.
        this.detectPayableFallbackContracts(sourceUnit);
        this.markPayableFallbackTypeConversionArgs(sourceUnit);

        // Phase 1: Collect variables that need payable (selfdestruct/transfer/send/call.value).
        this.collectPayableRequiredVariables(sourceUnit);

        // Phase 1.5 + 1.6 + 1.7: assignment tracking + function-argument propagation +
        // reverse propagation from function return types.
        // Keep looping until payableRequiredVars stops growing.
        let prevSize: number;
        do {
            prevSize = this.payableRequiredVars.size;
            // Phase 1.5: Track assignments and initializers flowing into payable variables.
            this.collectAssignmentSources(sourceUnit);
            // Phase 1.6: Track function call arguments.
            this.collectFunctionCallArguments(sourceUnit);
            // Phase 1.7: Reverse-propagate function return types.
            this.collectFunctionReturnValueSources(sourceUnit);
        } while (this.payableRequiredVars.size > prevSize);

        // Phase 2: Change variable declarations to address payable.
        this.convertVariableDeclarations(sourceUnit, context);
        
        // Phase 2.5: Convert function return types to address payable as well.
        this.convertFunctionReturnTypes(sourceUnit, context);

        // Phase 3: Fix remaining implicit address → address payable conversion errors.
        // After declarations are made payable in Phase 2/2.5, insert
        // address(uint160()) casts where assignments or function arguments still
        // rely on an implicit address → address payable conversion.
        this.insertPayableCasts(sourceUnit, context);
    }

    /**
     * Phase 3: Fix remaining implicit address → address payable conversion errors.
     *
     * Once Phase 2/2.5 changes variable declarations to address payable,
     * assignments from values that are still plain address (non-payable)
     * become implicit-conversion errors.
     * Insert address(uint160(value)) casts when propagation could not make the
     * source payable, such as return values from external contracts.
     *
     * Target patterns:
     *   - VariableDeclarationStatement: address payable x = nonPayableFunc();
     *     → address payable x = address(uint160(nonPayableFunc()));
     *   - Assignment: payableVar = nonPayableExpr;
     *     → payableVar = address(uint160(nonPayableExpr));
        *   - FunctionCall argument: func(nonPayableExpr) where the parameter is address payable
     *     → func(address(uint160(nonPayableExpr)))
     *   - Return: return nonPayableExpr; (the function returns address payable)
     *     → return address(uint160(nonPayableExpr));
     *
     * Note: the payable() cast is only available from 0.6 onward and cannot be used here.
     * address(uint160(x)) is the only way to obtain address payable in 0.5.
     */
    private insertPayableCasts(node: ASTNode, context: ASTContext): void {
        // Check VariableDeclarationStatement initializers.
        if (node instanceof VariableDeclarationStatement) {
            const initValue = node.vInitialValue;
            if (initValue) {
                for (const decl of node.vDeclarations) {
                    if (decl && this.isVarDeclPayable(decl)) {
                        // Insert a cast when the initializer is address (non-payable).
                        if (this.needsPayableCast(initValue)) {
                            const cast = this.createPayableCast(initValue, context);
                            if (cast) {
                                node.vInitialValue = cast;
                                cast.parent = node;
                                console.log(
                                    `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                                    `Inserted address(uint160()) cast into initializer - ${decl.name}`
                                );
                            }
                        }
                        break;
                    }
                }
            }
        }

        // Check the right-hand side of assignments.
        if (node instanceof Assignment) {
            const leftExpr = node.vLeftHandSide;
            const rightExpr = node.vRightHandSide;

            if (leftExpr instanceof Identifier) {
                const leftRefId = leftExpr.referencedDeclaration;
                if (leftRefId && this.payableRequiredVars.has(leftRefId)) {
                    if (this.needsPayableCast(rightExpr)) {
                        const cast = this.createPayableCast(rightExpr, context);
                        if (cast) {
                            node.vRightHandSide = cast;
                            cast.parent = node;
                            console.log(
                                `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                                    `Inserted address(uint160()) cast into assignment RHS - ${leftExpr.name}`
                            );
                        }
                    }
                }
            }

            // When the left-hand side is an IndexAccess (for example, refLevels[i] = current),
            // insert a cast into the RHS if the array variable is address payable[].
            if (leftExpr instanceof IndexAccess) {
                const baseExpr = leftExpr.vBaseExpression;
                if (baseExpr instanceof Identifier) {
                    const baseRefId = baseExpr.referencedDeclaration;
                    if (baseRefId && this.payableRequiredVars.has(baseRefId)) {
                        if (this.needsPayableCast(rightExpr)) {
                            const cast = this.createPayableCast(rightExpr, context);
                            if (cast) {
                                node.vRightHandSide = cast;
                                cast.parent = node;
                                console.log(
                                    `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                                    `Inserted address(uint160()) cast into array element assignment RHS - ${baseExpr.name}[i]`
                                );
                            }
                        }
                    }
                }
            }
        }

        // Check return statements when the function returns address payable.
        if (node instanceof Return) {
            const returnExpr = node.vExpression;
            if (returnExpr && this.needsPayableCast(returnExpr)) {
            // Check whether the parent function returns address payable.
                const parentFunc = this.findParentFunction(node);
                if (parentFunc) {
                    const returnParams = parentFunc.vReturnParameters?.vParameters || [];
                    const hasPayableReturn = returnParams.some(p => this.payableRequiredVars.has(p.id));
                    if (hasPayableReturn) {
                        const cast = this.createPayableCast(returnExpr, context);
                        if (cast) {
                            (node as any).vExpression = cast;
                            cast.parent = node;
                            console.log(
                                `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                                `Inserted address(uint160()) cast into return statement - ${parentFunc.name || 'anonymous'}`
                            );
                        }
                    }
                }
            }
        }

        // Check function call arguments.
        if (node instanceof FunctionCall && (node as any).kind !== 'typeConversion') {
            this.insertPayableCastsForFuncArgs(node, context);
            // Insert casts for StructConstructorCall arguments as well.
            if ((node as any).kind === FunctionCallKind.StructConstructorCall) {
                this.insertPayableCastsForStructConstructorArgs(node, context);
            }
            // Insert casts for array.push() arguments as well.
            this.insertPayableCastsForPushArgs(node, context);
            // Insert casts for selfdestruct / suicide arguments as well.
            this.insertPayableCastsForSelfdestruct(node, context);
        }

        // Insert casts for ModifierInvocation arguments as well.
        if (node instanceof ModifierInvocation) {
            this.insertPayableCastsForModifierArgs(node, context);
        }

        for (const child of node.children) {
            this.insertPayableCasts(child, context);
        }
    }

    /**
     * Insert casts when a function call passes an address value to an address payable parameter.
     */
    private insertPayableCastsForFuncArgs(call: FunctionCall, context: ASTContext): void {
        const expr = call.vExpression;
        let functionRefId: number | undefined;
        if (expr instanceof Identifier) {
            functionRefId = expr.referencedDeclaration;
        } else if (expr instanceof MemberAccess) {
            functionRefId = (expr as any).referencedDeclaration;
        }
        if (!functionRefId || functionRefId < 0) return;

        let funcDef = this.functionMap.get(functionRefId);
        // new Contract(...) pattern: look up the constructor.
        if (!funcDef) {
            funcDef = this.findConstructorFromContractMap(functionRefId);
        }
        if (!funcDef) return;

        const params = funcDef.vParameters?.vParameters || [];
        const args = call.vArguments;

        for (let i = 0; i < args.length && i < params.length; i++) {
            const param = params[i];
            const arg = args[i];

            if (!this.payableRequiredVars.has(param.id)) continue;
            if (!this.needsPayableCast(arg)) continue;

            const cast = this.createPayableCast(arg, context);
            if (cast) {
                call.vArguments[i] = cast;
                cast.parent = call;
                console.log(
                    `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                    `Inserted address(uint160()) cast into function argument - ${funcDef.name || 'anonymous'}() parameter ${param.name}`
                );
            }
        }
    }

    /**
     * Phase 3: Insert casts when ModifierInvocation arguments pass an address value
     * to an address payable parameter.
     */
    private insertPayableCastsForModifierArgs(mod: ModifierInvocation, context: ASTContext): void {
        const args = mod.vArguments;
        if (!args || args.length === 0) return;

        let targetDef: FunctionDefinition | undefined;
        try {
            const target = mod.vModifier;
            if (target instanceof ContractDefinition) {
                targetDef = target.vFunctions.find(
                    fn => fn.isConstructor || (fn as any).kind === 'constructor'
                );
                if (!targetDef) {
                    targetDef = target.vFunctions.find(fn => fn.name === target.name);
                }
            } else if (target && 'vParameters' in target) {
                targetDef = target as any;
            }
        } catch {
            const modName = mod.vModifierName;
            const name = (modName as any)?.name;
            if (name) {
                for (const [, funcDef] of this.functionMap) {
                    if (funcDef.name === name && (funcDef.isConstructor || (funcDef as any).kind === 'constructor')) {
                        targetDef = funcDef;
                        break;
                    }
                }
            }
        }

        if (!targetDef) return;

        const params = targetDef.vParameters?.vParameters || [];
        for (let i = 0; i < args.length && i < params.length; i++) {
            const param = params[i];
            const arg = args[i];

            if (!this.payableRequiredVars.has(param.id)) continue;
            if (!this.needsPayableCast(arg)) continue;

            const cast = this.createPayableCast(arg, context);
            if (cast) {
                (mod as any).vArguments[i] = cast;
                cast.parent = mod;
                console.log(
                    `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                    `Inserted address(uint160()) cast into ModifierInvocation argument - ${targetDef.name || 'anonymous'}() parameter ${param.name}`
                );
            }
        }
    }

    /**
     * Phase 3: Insert casts when StructConstructorCall arguments pass an address value
     * to an address payable member.
     */
    private insertPayableCastsForStructConstructorArgs(call: FunctionCall, context: ASTContext): void {
        const expr = call.vExpression;
        let structDef: StructDefinition | undefined;

        try {
            if (expr instanceof Identifier) {
                const refDecl = (expr as any).vReferencedDeclaration;
                if (refDecl instanceof StructDefinition) {
                    structDef = refDecl;
                }
            }
        } catch {
            // Failed to resolve the reference.
        }

        if (!structDef) return;

        const members = structDef.vMembers;
        const args = call.vArguments;
        const fieldNames = (call as any).fieldNames as string[] | undefined;

        for (let i = 0; i < args.length; i++) {
            let member: VariableDeclaration | undefined;
            if (fieldNames && fieldNames.length > 0) {
                member = members.find(m => m.name === fieldNames[i]);
            } else if (i < members.length) {
                member = members[i];
            }

            if (!member) continue;

            const isMemberPayable = this.payableRequiredVars.has(member.id) ||
                this.structMembersToConvert.has(member.name);

            if (!isMemberPayable) continue;

            const arg = args[i];
            if (!this.needsPayableCast(arg)) continue;

            const cast = this.createPayableCast(arg, context);
            if (cast) {
                call.vArguments[i] = cast;
                cast.parent = call;
                console.log(
                    `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                    `Inserted address(uint160()) cast into StructConstructorCall argument - ${structDef.name}.${member.name}`
                );
            }
        }
    }

    /**
     * Phase 3: Insert casts when array.push() pushes an address value into an
     * address payable array.
     */
    private insertPayableCastsForPushArgs(call: FunctionCall, context: ASTContext): void {
        const expr = call.vExpression;
        if (!(expr instanceof MemberAccess)) return;
        if (expr.memberName !== 'push') return;
        if (call.vArguments.length === 0) return;

        const baseExpr = expr.vExpression;
        let isPayableArray = false;

        if (baseExpr instanceof Identifier) {
            const refId = baseExpr.referencedDeclaration;
            isPayableArray = !!(refId && this.payableRequiredVars.has(refId));
        } else if (baseExpr instanceof MemberAccess) {
            isPayableArray = this.structMembersToConvert.has(baseExpr.memberName);
        } else if (baseExpr instanceof IndexAccess) {
            const mappingBase = baseExpr.vBaseExpression;
            if (mappingBase instanceof Identifier) {
                const refId = mappingBase.referencedDeclaration;
                isPayableArray = !!(refId && this.payableRequiredVars.has(refId));
            }
        }

        if (!isPayableArray) return;

        for (let i = 0; i < call.vArguments.length; i++) {
            const arg = call.vArguments[i];
            if (!this.needsPayableCast(arg)) continue;

            const cast = this.createPayableCast(arg, context);
            if (cast) {
                call.vArguments[i] = cast;
                cast.parent = call;
                console.log(
                    `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                    `Inserted address(uint160()) cast into array.push() argument`
                );
            }
        }
    }

    /**
     * Phase 3: Insert address(uint160()) when selfdestruct/suicide receives
     * an address (non-payable) argument.
     *
     * Example: selfdestruct(address(CompanyShare))
     *     → selfdestruct(address(uint160(address(CompanyShare))))
     */
    private insertPayableCastsForSelfdestruct(call: FunctionCall, context: ASTContext): void {
        const expr = call.vExpression;
        if (!(expr instanceof Identifier)) return;
        if (expr.name !== 'selfdestruct' && expr.name !== 'suicide') return;
        if (call.vArguments.length === 0) return;

        const arg = call.vArguments[0];
        if (!this.needsPayableCast(arg)) return;

        const cast = this.createPayableCast(arg, context);
        if (cast) {
            call.vArguments[0] = cast;
            cast.parent = call;
            console.log(
                `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                `Inserted address(uint160()) cast into selfdestruct argument`
            );
        }
    }

    /**
     * Check whether an expression returns address (non-payable) and therefore
     * needs a cast to address payable.
     *
     * A cast is required when:
     * - the expression's typeString is 'address' (non-payable)
     * - the expression is not already wrapped in address(uint160())
     * - the expression is not msg.sender (already address payable)
     * - the expression is not a variable reference already present in payableRequiredVars
     *   (its declaration has already been changed to payable)
     */
    private needsPayableCast(expr: ASTNode): boolean {
        const typeStr = (expr as any).typeString || '';

        // No cast is needed for address payable.
        if (typeStr === 'address payable' || typeStr.includes('address payable')) {
            return false;
        }

        // No cast is needed for non-address types.
        if (typeStr !== 'address') {
            return false;
        }

        // msg.sender is already address payable.
        if (expr instanceof MemberAccess) {
            if (this.isMsgSenderAccess(expr)) return false;
        }

        // No cast is needed when the referenced variable is already tracked as payable.
        // Its typeString may still be stale because the declaration was updated in Phase 2.
        if (expr instanceof Identifier) {
            const refId = expr.referencedDeclaration;
            if (refId && this.payableRequiredVars.has(refId)) {
                return false;
            }
            // Skip msg.
            if (expr.name === 'msg') return false;
        }

        // No cast is needed if the expression is already wrapped in address(uint160()).
        if (expr instanceof FunctionCall) {
            if (this.isAddressUint160Wrapped(expr)) return false;
        }

        return true;
    }

    /**
     * Check whether an expression is already wrapped in address(uint160(...)).
     */
    private isAddressUint160Wrapped(node: FunctionCall): boolean {
        if ((node as any).kind !== 'typeConversion') return false;
        const expr = node.vExpression;
        if (!(expr instanceof Identifier) || expr.name !== 'address') return false;
        if (node.vArguments.length !== 1) return false;
        const inner = node.vArguments[0];
        if (!(inner instanceof FunctionCall)) return false;
        if ((inner as any).kind !== 'typeConversion') return false;
        const innerExpr = inner.vExpression;
        if (innerExpr instanceof Identifier && innerExpr.name === 'uint160') return true;
        return false;
    }

    /**
     * Create a cast that converts an expression to address payable.
     *
     * If the expression is already address(X):
     *   → use upgradeAddressToPayable to produce address(uint160(X)) or
     *     address(uint160(address(X)))
     * Otherwise:
     *   → create a new address(uint160(expr)) with createAddressUint160Cast
     */
    private createPayableCast(expr: ASTNode, context: ASTContext): FunctionCall | null {
        // If the expression is already wrapped in address(), insert uint160 inside it.
        if (expr instanceof FunctionCall &&
            (expr as any).kind === 'typeConversion') {
            const callExpr = expr.vExpression;
            if (callExpr instanceof Identifier && callExpr.name === 'address') {
                return this.upgradeAddressToPayable(expr, context);
            }
        }
          // Otherwise, create a normal address(uint160(expr)).
        return this.createAddressUint160Cast(expr, context);
    }

    /**
      * Upgrade an existing address(X) node to address(uint160(X)) or
      * address(uint160(address(X))).
      *
      * When X is address:
     *   address(addrVar) → address(uint160(addrVar))
      *   (insert uint160 inside address)
      *
      * When X is a contract type:
     *   address(contractVar) → address(uint160(address(contractVar)))
      *   (uint160(contractType) is invalid, so keep address() and add an outer wrapper)
      */
    private upgradeAddressToPayable(addressCall: FunctionCall, context: ASTContext): FunctionCall | null {
        if (addressCall.vArguments.length !== 1) return null;
        const innerArg = addressCall.vArguments[0];
        const innerTypeStr = (innerArg as any).typeString || '';

        try {
            let nextId = context.lastId + 1;

            if (innerTypeStr.startsWith('contract ') || innerTypeStr.startsWith('interface ') || innerTypeStr.startsWith('library ')) {
                // Contract type: address(contractVar) → address(uint160(address(contractVar)))
                // Wrap the existing address(contractVar) in uint160(), then add a new outer address().

                // Create uint160(address(contractVar)).
                const uint160Identifier = new Identifier(
                    nextId++,
                    addressCall.src || '0:0:0',
                    'type(uint160)',
                    undefined,
                    'uint160',
                    -1
                );
                context.register(uint160Identifier);

                const uint160Call = new FunctionCall(
                    nextId++,
                    addressCall.src || '0:0:0',
                    'uint160',
                    't_uint160',
                    FunctionCallKind.TypeConversion,
                    uint160Identifier,
                    [addressCall as any]
                );
                (addressCall as any).parent = uint160Call;
                uint160Identifier.parent = uint160Call;
                context.register(uint160Call);

                // Create the new outer address(uint160(address(contractVar))).
                const outerAddressIdentifier = new Identifier(
                    nextId++,
                    addressCall.src || '0:0:0',
                    'type(address)',
                    undefined,
                    'address',
                    -1
                );
                context.register(outerAddressIdentifier);

                const outerAddressCall = new FunctionCall(
                    nextId++,
                    addressCall.src || '0:0:0',
                    'address',
                    't_address_payable',
                    FunctionCallKind.TypeConversion,
                    outerAddressIdentifier,
                    [uint160Call]
                );
                uint160Call.parent = outerAddressCall;
                outerAddressIdentifier.parent = outerAddressCall;
                context.register(outerAddressCall);

                console.log(
                    `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                    `Upgraded address(contract) → address(uint160(address(contract)))`
                );
                return outerAddressCall;
            } else {
                // address type: address(addrVar) → address(uint160(addrVar))
                // Wrap the existing address() argument in uint160().

                const uint160Identifier = new Identifier(
                    nextId++,
                    innerArg.src || '0:0:0',
                    'type(uint160)',
                    undefined,
                    'uint160',
                    -1
                );
                context.register(uint160Identifier);

                const uint160Call = new FunctionCall(
                    nextId++,
                    innerArg.src || '0:0:0',
                    'uint160',
                    't_uint160',
                    FunctionCallKind.TypeConversion,
                    uint160Identifier,
                    [innerArg as any]
                );
                (innerArg as any).parent = uint160Call;
                uint160Identifier.parent = uint160Call;
                context.register(uint160Call);

                // Replace the existing address() argument with uint160().
                addressCall.vArguments[0] = uint160Call;
                uint160Call.parent = addressCall;
                // Update the typeString to payable.
                (addressCall as any).typeString = 'address payable';

                console.log(
                    `[APPLIED] AddressPayableUpgrader Phase 3: ` +
                    `Upgraded address(X) → address(uint160(X)) (X is address)`
                );
                return addressCall;
            }
        } catch (e) {
            console.warn(`AddressPayableUpgrader: Failed to upgrade address → address(uint160()): ${e}`);
            return null;
        }
    }

    /**
     * Create the AST node for address(uint160(expr)).
     * Solidity 0.5 does not support payable(), so
     * address(uint160(x)) is used to produce address payable.
     */
    private createAddressUint160Cast(innerExpr: ASTNode, context: ASTContext): FunctionCall | null {
        try {
            let nextId = context.lastId + 1;

            // Create uint160(innerExpr).
            const uint160Identifier = new Identifier(
                nextId++,
                innerExpr.src || '0:0:0',
                'type(uint160)',
                undefined,
                'uint160',
                -1
            );
            context.register(uint160Identifier);

            const uint160Call = new FunctionCall(
                nextId++,
                innerExpr.src || '0:0:0',
                'uint160',
                't_uint160',
                FunctionCallKind.TypeConversion,
                uint160Identifier,
                [innerExpr as any]
            );
            (innerExpr as any).parent = uint160Call;
            uint160Identifier.parent = uint160Call;
            context.register(uint160Call);

            // Create address(uint160(innerExpr)).
            const addressIdentifier = new Identifier(
                nextId++,
                innerExpr.src || '0:0:0',
                'type(address)',
                undefined,
                'address',
                -1
            );
            context.register(addressIdentifier);

            const addressCall = new FunctionCall(
                nextId++,
                innerExpr.src || '0:0:0',
                'address',
                't_address_payable',
                FunctionCallKind.TypeConversion,
                addressIdentifier,
                [uint160Call]
            );
            uint160Call.parent = addressCall;
            addressIdentifier.parent = addressCall;
            context.register(addressCall);

            return addressCall;
        } catch (e) {
            console.warn(`AddressPayableUpgrader: Failed to create address(uint160()) cast: ${e}`);
            return null;
        }
    }

    /**
     * Check whether a variable declaration is address payable.
     */
    private isVarDeclPayable(varDecl: VariableDeclaration): boolean {
        const typeName = varDecl.vType;
        if (typeName instanceof ElementaryTypeName) {
            if (typeName.name === 'address' && (typeName as any).stateMutability === 'payable') {
                return true;
            }
        }
        // It is also payable when it is in payableRequiredVars and already converted.
        if (this.payableRequiredVars.has(varDecl.id) && this.convertedVars.has(varDecl.id)) {
            return true;
        }
        return false;
    }

    /**
     * Find the parent FunctionDefinition from a node.
     */
    private findParentFunction(node: ASTNode): FunctionDefinition | null {
        let current: ASTNode | undefined = node;
        while (current) {
            if (current instanceof FunctionDefinition) {
                return current;
            }
            current = current.parent;
        }
        return null;
    }

    /**
     * Phase 0: Collect every VariableDeclaration into an ID → VariableDeclaration map.
     * Used in Phase 1.5 to look up declared types.
     */
    private buildVarDeclMap(node: ASTNode): void {
        if (node instanceof VariableDeclaration) {
            this.varDeclMap.set(node.id, node);
        }
        for (const child of node.children) {
            this.buildVarDeclMap(child);
        }
    }

    /**
     * Phase 0: Add variables already declared as address payable to payableRequiredVars.
     * This lets Phase 1.5 track assignment sources for variables that are
     * originally declared as address payable in the source code.
     * Example: address payable newOwner; → also mark _newOwner as payable in newOwner = _newOwner;
     */
    private collectAlreadyPayableVariables(node: ASTNode): void {
        if (node instanceof VariableDeclaration) {
            const typeName = node.vType;
            if (typeName instanceof ElementaryTypeName) {
                if (typeName.name === 'address' && (typeName as any).stateMutability === 'payable') {
                    if (!this.payableRequiredVars.has(node.id)) {
                        this.payableRequiredVars.set(node.id, {
                            referencedDeclaration: node.id,
                            usageType: 'transfer'
                        });
                    }
                }
            }
        }
        for (const child of node.children) {
            this.collectAlreadyPayableVariables(child);
        }
    }

    /**
     * Phase 0.5: Detect contracts with a payable fallback function.
     * In v0.4: fallback = name === '' && stateMutability === 'payable'
     * In v0.5+: kind === 'fallback' && stateMutability === 'payable'
     */
    private detectPayableFallbackContracts(sourceUnit: ASTNode): void {
        // Step 1: Detect contracts that define a payable fallback directly.
        const allContracts: ContractDefinition[] = [];
        this.collectPayableFallbackDirect(sourceUnit, allContracts);

        // Step 2: Walk the inheritance chain and propagate the marker to derived
        // contracts when a base contract has a payable fallback.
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
     * Phase 0.5: Track type-conversion arguments into payable fallback contracts as payable.
     * Example: Token token = Token(_token); → if Token has a payable fallback,
     * treat _token as address payable.
     */
    private markPayableFallbackTypeConversionArgs(node: ASTNode): void {
        if (node instanceof FunctionCall && (node as any).kind === 'typeConversion') {
            const calledExpr = node.vExpression;
            let targetContractId: number | undefined;

            if (calledExpr instanceof Identifier) {
                targetContractId = calledExpr.referencedDeclaration;
            }

            if (targetContractId && this.payableFallbackContracts.has(targetContractId)) {
                for (const arg of node.vArguments) {
                    if (arg instanceof Identifier) {
                        const refId = arg.referencedDeclaration;
                        if (refId && refId > 0 && !this.payableRequiredVars.has(refId)) {
                            this.payableRequiredVars.set(refId, {
                                referencedDeclaration: refId,
                                usageType: 'transfer'
                            });
                            console.log(
                                `[APPLIED] AddressPayableUpgrader: Type conversion into payable fallback contract - ` +
                                `marked ${arg.name} as address payable`
                            );
                        }
                    }
                }
            }
        }
        for (const child of node.children) {
            this.markPayableFallbackTypeConversionArgs(child);
        }
    }
    
    /**
     * Phase 2.5: Convert return types for functions that return struct members.
     * Example: getChannel() returns (address[2], ...) → (address payable[2], ...)
     */
    private convertFunctionReturnTypes(node: ASTNode, context: ASTContext): void {
        if (node instanceof FunctionDefinition) {
            const returnParams = node.vReturnParameters;
            if (returnParams) {
                for (const param of returnParams.vParameters) {
                    // Case 1: The return parameter was added to payableRequiredVars in Phase 1.7.
                    if (this.payableRequiredVars.has(param.id) && !this.convertedVars.has(param.id)) {
                        this.convertToAddressPayable(param, context);
                        this.convertedVars.add(param.id);
                    }

                    // Case 2: Struct-member-related handling (existing logic).
                    const typeStr = param.typeString || '';
                    if (typeStr.includes('address[') && !typeStr.includes('address payable[')) {
                        if (this.structMembersToConvert.size > 0) {
                            this.convertToAddressPayable(param, context);
                            console.log(`[APPLIED] AddressPayableUpgrader: Converted function return type ${node.name || 'anonymous'} - ${typeStr} → address payable[]`);
                        }
                    }
                }
            }
        }
        
        // Recurse into child nodes.
        for (const child of node.children) {
            this.convertFunctionReturnTypes(child, context);
        }
    }

    /**
     * Phase 1.5: Track assignment sources flowing into address payable variables.
     * Example: if target = _target and target is payable, mark _target as payable too.
     * Example: if Channels[_lcID].partyAddresses[1] = _partyI and partyAddresses is payable,
     * mark _partyI as payable too.
     */
    private collectAssignmentSources(node: ASTNode): void {
        // Check VariableDeclarationStatement initializers.
        // Example: address payable ms = multisigs[i]; / address payable user = getUser(x);
        if (node instanceof VariableDeclarationStatement) {
            const initValue = node.vInitialValue;
            if (initValue) {
                for (const decl of node.vDeclarations) {
                    if (decl && this.payableRequiredVars.has(decl.id)) {
                        this.trackInitializerForPayable(initValue);
                        break;
                    }
                }
            }
        }

        // Check assignment statements.
        if (node instanceof Assignment) {
            const leftExpr = node.vLeftHandSide;
            const rightExpr = node.vRightHandSide;
            
            // Check whether the left-hand side is a variable tracked as address payable,
            // or a variable already declared as address payable.
            if (leftExpr instanceof Identifier) {
                const leftRefId = leftExpr.referencedDeclaration;
                let isLeftPayable = !!(leftRefId && this.payableRequiredVars.has(leftRefId));

                // If it is not in payableRequiredVars, inspect the declaration type directly.
                // This is a fallback when Phase 0 missed it.
                if (!isLeftPayable && leftRefId) {
                    const varDecl = this.varDeclMap.get(leftRefId);
                    if (varDecl) {
                        const vType = varDecl.vType;
                        if (vType instanceof ElementaryTypeName &&
                            vType.name === 'address' &&
                            (vType as any).stateMutability === 'payable') {
                            isLeftPayable = true;
                            this.payableRequiredVars.set(leftRefId, {
                                referencedDeclaration: leftRefId,
                                usageType: 'transfer'
                            });
                        }
                    }
                }

                if (isLeftPayable) {
                    // Track the right-hand-side variable as address payable as well.
                    if (rightExpr instanceof Identifier) {
                        const rightRefId = rightExpr.referencedDeclaration;
                        if (rightRefId && rightRefId > 0 && !this.payableRequiredVars.has(rightRefId)) {
                            this.payableRequiredVars.set(rightRefId, {
                                referencedDeclaration: rightRefId,
                                usageType: 'transfer'
                            });
                        }
                    }
                    // If the RHS is a contract type conversion, also track the source argument.
                    // Example: y = ContractType(addr) → also track addr.
                    if (rightExpr instanceof FunctionCall) {
                        this.trackTypeConversionArguments(rightExpr);
                    }
                    // If the RHS is an array element access, track the array as well.
                    // Example: payableVar = arr[i] → also track arr.
                    if (rightExpr instanceof IndexAccess) {
                        this.trackInitializerForPayable(rightExpr);
                    }
                    // If the RHS is a conditional expression, track both branches.
                    // Example: payableVar = cond ? a : b.
                    if (rightExpr instanceof Conditional) {
                        this.trackInitializerForPayable(rightExpr);
                    }
                }
            }
            
            // When the left-hand side is IndexAccess (assignment to an array element).
            // Example: Channels[_lcID].partyAddresses[1] = _partyI;
            if (leftExpr instanceof IndexAccess) {
                this.checkIndexAccessAssignment(leftExpr, rightExpr);
            }

            // When the left-hand side is MemberAccess (assignment to a struct member).
            // Example: plyr_[_pID].addr = _addr;
            // If addr is in structMembersToConvert, mark _addr as payable too.
            if (leftExpr instanceof MemberAccess) {
                const memberName = leftExpr.memberName;
                if (this.structMembersToConvert.has(memberName)) {
                    // Track the right-hand-side variable as address payable.
                    this.trackInitializerForPayable(rightExpr);
                    if (rightExpr instanceof Identifier) {
                        const rightRefId = rightExpr.referencedDeclaration;
                        if (rightRefId && rightRefId > 0 && !this.payableRequiredVars.has(rightRefId)) {
                            this.payableRequiredVars.set(rightRefId, {
                                referencedDeclaration: rightRefId,
                                usageType: 'transfer'
                            });
                            console.log(`[APPLIED] AddressPayableUpgrader: Tracked struct member assignment source ${rightExpr.name} → assignment to .${memberName}`);
                        }
                    }
                }
            }
        }

        // Recurse into child nodes.
        for (const child of node.children) {
            this.collectAssignmentSources(child);
        }
    }
    
    /**
     * Check assignments to IndexAccess expressions.
     * Example: Channels[_lcID].partyAddresses[1] = _partyI;
     * If partyAddresses is in structMembersToConvert, mark _partyI as payable too.
     */
    private checkIndexAccessAssignment(leftExpr: IndexAccess, rightExpr: ASTNode): void {
        const baseExpr = leftExpr.vBaseExpression;
        
        // MemberAccess case (struct.array[i] pattern).
        if (baseExpr instanceof MemberAccess) {
            const memberName = baseExpr.memberName;
            
            // Check whether this struct member is scheduled to be converted to payable.
            if (this.structMembersToConvert.has(memberName)) {
                // Track the right-hand-side variable as address payable as well.
                if (rightExpr instanceof Identifier) {
                    const rightRefId = rightExpr.referencedDeclaration;
                    if (rightRefId && rightRefId > 0) {
                        this.payableRequiredVars.set(rightRefId, {
                            referencedDeclaration: rightRefId,
                            usageType: 'transfer'
                        });
                        console.log(`[APPLIED] AddressPayableUpgrader: Tracked assignment source ${rightExpr.name} → assignment to ${memberName}[i]`);
                    }
                }
            }
        }
    }

    /**
     * Track arguments of type conversions (such as contract type conversions) as payable.
     * Example: in jpyc = JPYC(_tokenAddress), if jpyc must be payable,
     * also mark _tokenAddress as payable.
     */
    private trackTypeConversionArguments(call: FunctionCall): void {
        if ((call as any).kind === 'typeConversion') {
            for (const arg of call.vArguments) {
                if (arg instanceof Identifier) {
                    const refId = arg.referencedDeclaration;
                    if (refId && refId > 0 && !this.payableRequiredVars.has(refId)) {
                        this.payableRequiredVars.set(refId, {
                            referencedDeclaration: refId,
                            usageType: 'transfer'
                        });
                        console.log(
                            `[APPLIED] AddressPayableUpgrader: Propagated type-conversion argument - ` +
                            `${arg.name} is used in a contract type conversion assigned to a payable variable`
                        );
                    }
                }
            }
        }
    }

    /**
     * Recursively track initializer expressions and assignment RHS values.
     * Handles Identifier / IndexAccess / FunctionCall (typeConversion).
     */
    private trackInitializerForPayable(expr: ASTNode): void {
        // Simple variable reference.
        if (expr instanceof Identifier) {
            const refId = expr.referencedDeclaration;
            if (refId && refId > 0 && !this.payableRequiredVars.has(refId)) {
                this.payableRequiredVars.set(refId, {
                    referencedDeclaration: refId,
                    usageType: 'transfer'
                });
                console.log(
                    `[APPLIED] AddressPayableUpgrader: Tracked initializer expression - marked ${expr.name} as payable`
                );
            }
        }
        // Array element access: arr[i] → the array type itself may need to become address payable[].
        if (expr instanceof IndexAccess) {
            const base = expr.vBaseExpression;
            if (base instanceof Identifier) {
                const refId = base.referencedDeclaration;
                if (refId && refId > 0 && !this.payableRequiredVars.has(refId)) {
                    this.payableRequiredVars.set(refId, {
                        referencedDeclaration: refId,
                        usageType: 'transfer'
                    });
                    console.log(
                        `[APPLIED] AddressPayableUpgrader: Tracked array initializer - marked ${base.name}[] as payable`
                    );
                }
            }
            // Nested MemberAccess case: struct.array[i]
            if (base instanceof MemberAccess) {
                const memberName = base.memberName;
                if (!this.structMembersToConvert.has(memberName)) {
                    this.structMembersToConvert.set(memberName, 'transfer');
                }
            }
        }
        // FunctionCall (typeConversion): JPYC(_addr) → track _addr.
        if (expr instanceof FunctionCall) {
            if ((expr as any).kind === 'typeConversion') {
                this.trackTypeConversionArguments(expr);
            }
            // Regular function calls are handled in Phase 1.7.
        }
        // Conditional expression: cond ? trueExpr : falseExpr → track both branches.
        if (expr instanceof Conditional) {
            this.trackInitializerForPayable(expr.vTrueExpression);
            this.trackInitializerForPayable(expr.vFalseExpression);
        }
    }

    /**
     * Phase 1.6: Track function call arguments.
     * Arguments passed to functions with address payable parameters also need to
     * become address payable.
     *
     * Logic:
     * 1. First collect all FunctionDefinition nodes in the SourceUnit and build a map
     * 2. Walk all FunctionCall nodes and check whether the callee parameter must be payable
     * 3. Track argument variables corresponding to payable parameters as payable too
     */
    private collectFunctionCallArguments(sourceUnit: ASTNode): void {
        // functionMap was already built in Phase 0.
        this.walkFunctionCalls(sourceUnit, this.functionMap);
        // Track arguments in ModifierInvocation (modifier / base constructor calls).
        this.walkModifierInvocations(sourceUnit);
        // Track StructConstructorCall arguments.
        this.walkStructConstructorCalls(sourceUnit);
        // Track array.push() arguments.
        this.walkArrayPushCalls(sourceUnit);
    }

    /**
     * Recursively collect every FunctionDefinition in the SourceUnit.
     */
    private collectFunctionDefinitions(node: ASTNode, map: Map<number, FunctionDefinition>): void {
        if (node instanceof FunctionDefinition) {
            map.set(node.id, node);
        }
        for (const child of node.children) {
            this.collectFunctionDefinitions(child, map);
        }
    }

    /**
     * Phase 0: Collect every ContractDefinition in the SourceUnit.
     */
    private collectContractDefinitions(node: ASTNode): void {
        if (node instanceof ContractDefinition) {
            this.contractMap.set(node.id, node);
        }
        for (const child of node.children) {
            this.collectContractDefinitions(child);
        }
    }

    /**
     * Get the constructor FunctionDefinition from a contract ID.
     * Used for new Contract(...) patterns and ModifierInvocation handling.
     */
    private findConstructorFromContractMap(contractId: number): FunctionDefinition | undefined {
        const contract = this.contractMap.get(contractId);
        if (!contract) return undefined;

        // v0.5+ style: kind === 'constructor'
        let ctor = contract.vFunctions.find(
            fn => fn.isConstructor || (fn as any).kind === 'constructor'
        );
        // v0.4 style: function name == contract name
        if (!ctor) {
            ctor = contract.vFunctions.find(fn => fn.name === contract.name);
        }
        return ctor;
    }

    /**
     * Get the contract definition ID from a NewExpression.
     * Used for the new Contract(...) pattern.
     *
     * AST structure:
     *   FunctionCall (kind=functionCall)
     *     └── vExpression: NewExpression
     *           └── vTypeName: UserDefinedTypeName
     *                 └── vReferencedDeclaration → ContractDefinition
     */
    private getContractIdFromNewExpression(expr: ASTNode): number | undefined {
        // Check for NewExpression by class name.
        if (expr.constructor?.name === 'NewExpression') {
            const vTypeName = (expr as any).vTypeName;
            if (vTypeName) {
                // For UserDefinedTypeName, read referencedDeclaration.
                const refDecl = (vTypeName as any).referencedDeclaration;
                if (typeof refDecl === 'number' && refDecl > 0) {
                    return refDecl;
                }
                // Fall back to vReferencedDeclaration.
                const vRefDecl = (vTypeName as any).vReferencedDeclaration;
                if (vRefDecl && typeof vRefDecl.id === 'number') {
                    return vRefDecl.id;
                }
            }
        }
        // typeString-based fallback: "type(contract Foo)" pattern.
        const ts = (expr as any).typeString || '';
        if (ts.startsWith('type(contract ') || ts.startsWith('type(interface ')) {
            const vTypeName = (expr as any).vTypeName;
            if (vTypeName) {
                const refDecl = (vTypeName as any).referencedDeclaration;
                if (typeof refDecl === 'number' && refDecl > 0) {
                    return refDecl;
                }
            }
        }
        return undefined;
    }

    /**
     * Walk all FunctionCall nodes and track arguments passed to payable parameters.
     */
    private walkFunctionCalls(node: ASTNode, functionMap: Map<number, FunctionDefinition>): void {
        if (node instanceof FunctionCall) {
            this.checkFunctionCallArgs(node, functionMap);
        }
        for (const child of node.children) {
            this.walkFunctionCalls(child, functionMap);
        }
    }

    /**
     * Phase 1.6: Track arguments of ModifierInvocation (modifier / base constructor).
     *
     * In v0.4, base constructor calls appear in the constructor's modifier list.
     * Example: constructor(...) Crowdsale(_startTime, _endTime, _rate, _wallet) { }
     *     → if _wallet is a payable parameter, mark the passed argument as payable too
     *
     * Regular modifiers are handled the same way:
     * Example: function execute(address _to, ...) notNull(_to) { }
     *     → if notNull's address parameter is payable, mark _to as payable too
     */
    private walkModifierInvocations(node: ASTNode): void {
        if (node instanceof FunctionDefinition) {
            const modifiers = node.vModifiers;
            if (modifiers) {
                for (const mod of modifiers) {
                    this.checkModifierInvocationArgs(mod);
                }
            }
        }
        for (const child of node.children) {
            this.walkModifierInvocations(child);
        }
    }

    /**
     * Check ModifierInvocation arguments and track those passed to payable parameters.
     */
    private checkModifierInvocationArgs(mod: ModifierInvocation): void {
        const args = mod.vArguments;
        if (!args || args.length === 0) return;

        // Resolve the callee.
        let targetDef: FunctionDefinition | undefined;
        try {
            const target = mod.vModifier;
            if (target instanceof ContractDefinition) {
                // Base constructor call → find the contract constructor.
                targetDef = target.vFunctions.find(
                    fn => fn.isConstructor || (fn as any).kind === 'constructor'
                );
                // v0.4 style: function name == contract name
                if (!targetDef) {
                    targetDef = target.vFunctions.find(fn => fn.name === target.name);
                }
            } else if (target && 'vParameters' in target) {
                // ModifierDefinition → has parameters
                targetDef = target as any;
            }
        } catch {
            // If vModifier resolution fails, search functionMap by name.
            const modName = mod.vModifierName;
            const name = (modName as any)?.name;
            if (name) {
                for (const [, funcDef] of this.functionMap) {
                    if (funcDef.name === name && (funcDef.isConstructor || (funcDef as any).kind === 'constructor')) {
                        targetDef = funcDef;
                        break;
                    }
                }
            }
        }

        if (!targetDef) return;

        const params = targetDef.vParameters?.vParameters || [];
        for (let i = 0; i < args.length && i < params.length; i++) {
            const param = params[i];
            const arg = args[i];

            if (!this.payableRequiredVars.has(param.id)) continue;

            if (arg instanceof Identifier) {
                if (arg.name === 'msg') continue;
                const argRefId = arg.referencedDeclaration;
                if (argRefId && argRefId > 0 && !this.payableRequiredVars.has(argRefId)) {
                    const paramInfo = this.payableRequiredVars.get(param.id);
                    this.payableRequiredVars.set(argRefId, {
                        referencedDeclaration: argRefId,
                        usageType: paramInfo?.usageType || 'transfer'
                    });
                    console.log(
                        `[APPLIED] AddressPayableUpgrader: Propagated ModifierInvocation argument - ` +
                        `${arg.name} is tracked because it is passed to payable parameter ${param.name} of ${targetDef.name || 'anonymous'}()`
                    );
                }
            }
        }
    }

    /**
     * Phase 1.6: Track StructConstructorCall arguments.
     *
     * Example: participants.push(Participant(sender, amountCredited))
     *     → if Participant.etherAddress is address payable, mark sender as payable too
     */
    private walkStructConstructorCalls(node: ASTNode): void {
        if (node instanceof FunctionCall && (node as any).kind === FunctionCallKind.StructConstructorCall) {
            this.checkStructConstructorArgs(node);
        }
        for (const child of node.children) {
            this.walkStructConstructorCalls(child);
        }
    }

    /**
     * Check StructConstructorCall arguments and track those corresponding to payable members.
     */
    private checkStructConstructorArgs(call: FunctionCall): void {
        const expr = call.vExpression;
        let structDef: StructDefinition | undefined;

        // Resolve the target StructDefinition.
        try {
            if (expr instanceof Identifier) {
                const refDecl = (expr as any).vReferencedDeclaration;
                if (refDecl instanceof StructDefinition) {
                    structDef = refDecl;
                }
            }
        } catch {
            // Failed to resolve the reference.
        }

        if (!structDef) return;

        const members = structDef.vMembers;
        const args = call.vArguments;
        const fieldNames = (call as any).fieldNames as string[] | undefined;

        for (let i = 0; i < args.length; i++) {
            let member: VariableDeclaration | undefined;
            if (fieldNames && fieldNames.length > 0) {
                // Named arguments: MyStruct({field1: val1, field2: val2})
                member = members.find(m => m.name === fieldNames[i]);
            } else if (i < members.length) {
                // Positional arguments: MyStruct(val1, val2)
                member = members[i];
            }

            if (!member) continue;

            // Check whether the member is in payableRequiredVars or structMembersToConvert.
            const isMemberPayable = this.payableRequiredVars.has(member.id) ||
                this.structMembersToConvert.has(member.name);

            if (!isMemberPayable) continue;

            const arg = args[i];
            if (arg instanceof Identifier) {
                if (arg.name === 'msg') continue;
                const argRefId = arg.referencedDeclaration;
                if (argRefId && argRefId > 0 && !this.payableRequiredVars.has(argRefId)) {
                    this.payableRequiredVars.set(argRefId, {
                        referencedDeclaration: argRefId,
                        usageType: 'transfer'
                    });
                    console.log(
                        `[APPLIED] AddressPayableUpgrader: Propagated StructConstructorCall argument - ` +
                        `${arg.name} is tracked because it is passed to payable member ${structDef.name}.${member.name}`
                    );
                }
            }
        }
    }

    /**
     * Phase 1.6: Track array.push() arguments.
     *
     * Example: fiatInvestors.push(target)
     *     → if fiatInvestors is address payable[], mark target as payable too
     */
    private walkArrayPushCalls(node: ASTNode): void {
        if (node instanceof FunctionCall && (node as any).kind === FunctionCallKind.FunctionCall) {
            this.checkArrayPushArgs(node);
        }
        for (const child of node.children) {
            this.walkArrayPushCalls(child);
        }
    }

    /**
     * Check array.push() arguments and track those pushed into payable arrays.
     */
    private checkArrayPushArgs(call: FunctionCall): void {
        const expr = call.vExpression;
        if (!(expr instanceof MemberAccess)) return;
        if (expr.memberName !== 'push') return;
        if (call.vArguments.length === 0) return;

        // Get the base expression of push (the array variable).
        const baseExpr = expr.vExpression;
        let arrayRefId: number | undefined;

        if (baseExpr instanceof Identifier) {
            arrayRefId = baseExpr.referencedDeclaration;
        } else if (baseExpr instanceof MemberAccess) {
            // struct.array.push() pattern
            const memberName = baseExpr.memberName;
            if (this.structMembersToConvert.has(memberName)) {
                // If the struct member is payable, the pushed argument must be payable too.
                for (const arg of call.vArguments) {
                    if (arg instanceof Identifier) {
                        const argRefId = arg.referencedDeclaration;
                        if (argRefId && argRefId > 0 && !this.payableRequiredVars.has(argRefId)) {
                            this.payableRequiredVars.set(argRefId, {
                                referencedDeclaration: argRefId,
                                usageType: 'transfer'
                            });
                            console.log(
                                `[APPLIED] AddressPayableUpgrader: Propagated struct.array.push() argument - ` +
                                `${arg.name} is tracked because it is pushed into payable array member ${memberName}`
                            );
                        }
                    }
                }
                return;
            }
        } else if (baseExpr instanceof IndexAccess) {
            // mapping[key].push() pattern — baseExpression is IndexAccess
            const mappingBase = baseExpr.vBaseExpression;
            if (mappingBase instanceof Identifier) {
                arrayRefId = mappingBase.referencedDeclaration;
            }
        }

        if (!arrayRefId) return;
        if (!this.payableRequiredVars.has(arrayRefId)) return;

        // If the array is payable, the pushed argument must be payable as well.
        for (const arg of call.vArguments) {
            if (arg instanceof Identifier) {
                if (arg.name === 'msg') continue;
                const argRefId = arg.referencedDeclaration;
                if (argRefId && argRefId > 0 && !this.payableRequiredVars.has(argRefId)) {
                    this.payableRequiredVars.set(argRefId, {
                        referencedDeclaration: argRefId,
                        usageType: 'transfer'
                    });
                    console.log(
                        `[APPLIED] AddressPayableUpgrader: Propagated array.push() argument - ` +
                        `${arg.name} is tracked because it is pushed into a payable array`
                    );
                }
            }
            // In push(arr[i]), track arr as well.
            if (arg instanceof IndexAccess) {
                this.trackInitializerForPayable(arg);
            }
        }
    }

    /**
     * Check function call arguments and track those corresponding to address payable parameters.
     */
    private checkFunctionCallArgs(call: FunctionCall, functionMap: Map<number, FunctionDefinition>): void {
        const expr = call.vExpression;

        // Resolve the callee function ID.
        let functionRefId: number | undefined;
        if (expr instanceof Identifier) {
            functionRefId = expr.referencedDeclaration;
        } else if (expr instanceof MemberAccess) {
            // Patterns like this.someFunction(addr) or contract.someFunction(addr)
            functionRefId = (expr as any).referencedDeclaration;
        }

        // new Contract(...) pattern: get the contract definition from NewExpression.
        let newExprContractId: number | undefined;
        if (!functionRefId || functionRefId < 0) {
            newExprContractId = this.getContractIdFromNewExpression(expr);
            if (newExprContractId) {
                functionRefId = newExprContractId;
            }
        }

        if (!functionRefId || functionRefId < 0) return;

        // Resolve the function definition.
        let funcDef = functionMap.get(functionRefId);

        // new Contract(...) pattern: when functionRefId points to a contract definition,
        // look up its constructor (constructor or the v0.4-style contract-name function).
        if (!funcDef) {
            funcDef = this.findConstructorFromContractMap(functionRefId);
        }
        
        if (!funcDef) return;

        const params = funcDef.vParameters?.vParameters || [];
        const args = call.vArguments;

        // Check each argument against the corresponding parameter.
        for (let i = 0; i < args.length && i < params.length; i++) {
            const param = params[i];
            const arg = args[i];

            // Check whether the parameter is tracked as requiring payable.
            if (!this.payableRequiredVars.has(param.id)) continue;

            // If the argument is an Identifier, track that variable as payable too.
            if (arg instanceof Identifier) {
                // Skip msg.sender because it is already address payable.
                if (arg.name === 'msg') continue;

                const argRefId = arg.referencedDeclaration;
                if (argRefId && argRefId > 0 && !this.payableRequiredVars.has(argRefId)) {
                    const paramInfo = this.payableRequiredVars.get(param.id);
                    this.payableRequiredVars.set(argRefId, {
                        referencedDeclaration: argRefId,
                        usageType: paramInfo?.usageType || 'transfer'
                    });
                    console.log(
                        `[APPLIED] AddressPayableUpgrader: Propagated function argument - ` +
                        `${arg.name} is tracked because it is passed to payable parameter ${param.name} of ${funcDef.name || 'anonymous'}()`
                    );
                }
            }
            // Also track MemberAccess arguments such as state.owner.
            else if (arg instanceof MemberAccess) {
                if (this.isMsgSenderAccess(arg)) continue;

                const baseExpr = arg.vExpression;
                if (baseExpr instanceof Identifier) {
                    const refId = baseExpr.referencedDeclaration;
                    if (refId && refId > 0 && !this.payableRequiredVars.has(refId)) {
                        const paramInfo = this.payableRequiredVars.get(param.id);
                        this.payableRequiredVars.set(refId, {
                            referencedDeclaration: refId,
                            usageType: paramInfo?.usageType || 'transfer'
                        });
                        console.log(
                            `[APPLIED] AddressPayableUpgrader: Propagated function argument (MemberAccess) - ` +
                            `${baseExpr.name}.${arg.memberName} is tracked because it is passed to a payable parameter of ${funcDef.name || 'anonymous'}()`
                        );
                    }
                }
            }
        }
    }

    // ========================================================================
    // Phase 1.7: Reverse propagation of function return types
    // When a payable variable is initialized or assigned from a function call,
    // that function's return type may also need to become address payable.
    // ========================================================================

    /**
     * Phase 1.7: Collect reverse propagation targets for function return types.
     */
    private collectFunctionReturnValueSources(sourceUnit: ASTNode): void {
        this.walkForReturnTypePropagation(sourceUnit);
    }

    /**
     * Walk Assignment and VariableDeclarationStatement nodes to detect cases where
     * a payable variable is assigned from a function return value.
     */
    private walkForReturnTypePropagation(node: ASTNode): void {
        // Assignment: payableVar = someFunc(...)
        if (node instanceof Assignment) {
            const leftExpr = node.vLeftHandSide;
            const rightExpr = node.vRightHandSide;
            if (rightExpr instanceof FunctionCall && (rightExpr as any).kind !== 'typeConversion') {
                let isLeftPayable = false;
                if (leftExpr instanceof Identifier) {
                    const leftRefId = leftExpr.referencedDeclaration;
                    isLeftPayable = !!(leftRefId && this.payableRequiredVars.has(leftRefId));
                }
                if (isLeftPayable) {
                    this.propagateToFunctionReturn(rightExpr);
                }
            }
        }

        // VariableDeclarationStatement: address payable x = someFunc(...)
        if (node instanceof VariableDeclarationStatement) {
            const initValue = node.vInitialValue;
            if (initValue instanceof FunctionCall && (initValue as any).kind !== 'typeConversion') {
                for (const decl of node.vDeclarations) {
                    if (decl && this.payableRequiredVars.has(decl.id)) {
                        this.propagateToFunctionReturn(initValue);
                        break;
                    }
                }
            }
        }

        for (const child of node.children) {
            this.walkForReturnTypePropagation(child);
        }
    }

    /**
     * Track function return parameters as payable and recursively track variables
     * returned by return statements.
     */
    private propagateToFunctionReturn(call: FunctionCall): void {
        const expr = call.vExpression;
        let funcRefId: number | undefined;
        if (expr instanceof Identifier) {
            funcRefId = expr.referencedDeclaration;
        } else if (expr instanceof MemberAccess) {
            funcRefId = (expr as any).referencedDeclaration;
        }
        if (!funcRefId) return;

        const funcDef = this.functionMap.get(funcRefId);
        if (!funcDef) return;

        // Track return parameters as payable.
        const returnParams = funcDef.vReturnParameters?.vParameters || [];
        let changed = false;
        for (const retParam of returnParams) {
            const typeStr = retParam.typeString || '';
            if (typeStr.includes('address') && !typeStr.includes('address payable')) {
                if (!this.payableRequiredVars.has(retParam.id)) {
                    this.payableRequiredVars.set(retParam.id, {
                        referencedDeclaration: retParam.id,
                        usageType: 'transfer'
                    });
                    changed = true;
                    console.log(
                        `[APPLIED] AddressPayableUpgrader: Reverse-propagated function return value - ` +
                        `marked return value ${retParam.name || '(unnamed)'} of ${funcDef.name || 'anonymous'}() as payable`
                    );
                }
            }
        }

        // Also track variables returned by return statements in the function body.
        if (changed && funcDef.vBody) {
            this.trackReturnStatements(funcDef.vBody);
        }
    }

    /**
     * Walk return statements in the function body and track returned variables as payable.
     */
    private trackReturnStatements(node: ASTNode): void {
        if (node instanceof Return) {
            const returnExpr = node.vExpression;
            if (returnExpr) {
                this.trackInitializerForPayable(returnExpr);
            }
        }
        for (const child of node.children) {
            this.trackReturnStatements(child);
        }
    }

    /**
     * Phase 1: Collect variables that require payable.
     */
    private collectPayableRequiredVariables(node: ASTNode): void {
        if (node instanceof FunctionCall) {
            const expr = node.vExpression;
            
            // Check arguments of selfdestruct / suicide.
            if (expr instanceof Identifier) {
                if (expr.name === 'selfdestruct' || expr.name === 'suicide') {
                    this.checkSelfdestructArg(node);
                }
            }

            // Check calls to transfer / send / call.value.
            if (expr instanceof MemberAccess) {
                if (expr.memberName === 'transfer' || expr.memberName === 'send') {
                    // address.transfer(uint256) and address.send(uint256) take one argument.
                    // ERC20.transfer(address,uint256) takes two arguments, so exclude it.
                    // Check the argument count to distinguish them from contract functions such as ERC20.transfer.
                    if (node.vArguments.length === 1) {
                        this.checkTransferSendTarget(expr);
                    }
                }
                
                // Check call.value() - addr.call.value(...) pattern.
                if (expr.memberName === 'value') {
                    this.checkCallValueTarget(expr);
                }
            }
        }

        // Recurse into child nodes.
        for (const child of node.children) {
            this.collectPayableRequiredVariables(child);
        }
    }

    /**
     * Check selfdestruct arguments and record variable references.
     */
    private checkSelfdestructArg(call: FunctionCall): void {
        if (call.vArguments.length === 0) return;

        const arg = call.vArguments[0];
        this.recordVariableIfNeeded(arg, 'selfdestruct');
    }

    /**
     * Check transfer / send targets.
     */
    private checkTransferSendTarget(memberAccess: MemberAccess): void {
        const target = memberAccess.vExpression;
        const usageType = memberAccess.memberName as 'transfer' | 'send';
        this.recordVariableIfNeeded(target, usageType);
    }

    /**
     * Check the target of call.value().
     * Pattern: addr.call.value(amount)(data)
     *          → MemberAccess(value) → MemberAccess(call) → Identifier(addr)
     */
    private checkCallValueTarget(valueAccess: MemberAccess): void {
        const callAccess = valueAccess.vExpression;
        
        // Check whether it is the .call member access.
        if (callAccess instanceof MemberAccess && callAccess.memberName === 'call') {
            const target = callAccess.vExpression;
            this.recordVariableIfNeeded(target, 'call.value');
        }
    }

    /**
     * Record variable references (shared helper).
     */
    private recordVariableIfNeeded(node: ASTNode, usageType: PayableRequiredVariable['usageType']): void {
        // Identifier case (variable reference)
        if (node instanceof Identifier) {
            // Skip msg.sender because it is already address payable.
            if (node.name === 'msg') return;
            
            const refId = node.referencedDeclaration;
            if (refId && refId > 0) {
                this.payableRequiredVars.set(refId, {
                    referencedDeclaration: refId,
                    usageType
                });
            }
        }
        
        // MemberAccess case (such as msg.sender or state.owner)
        if (node instanceof MemberAccess) {
            // Skip msg.sender.
            if (this.isMsgSenderAccess(node)) return;
            
            // When accessing a state variable, track that variable.
            const baseExpr = node.vExpression;
            if (baseExpr instanceof Identifier) {
                const refId = baseExpr.referencedDeclaration;
                if (refId && refId > 0) {
                    this.payableRequiredVars.set(refId, {
                        referencedDeclaration: refId,
                        usageType
                    });
                }
            }
            // Pattern A/A-2: member access through a struct index access
            // Example: plyr_[_pID].addr.transfer(_eth) → MemberAccess(addr).transfer()
            //          here, node = MemberAccess(addr), baseExpr = IndexAccess(plyr_[_pID])
            // Example: txs[i].user.send(txs[i].value) → MemberAccess(user).send()
            //          here, node = MemberAccess(user), baseExpr = IndexAccess(txs[i])
            else if (baseExpr instanceof IndexAccess) {
                // Record the struct member name (addr, user, etc.).
                this.structMembersToConvert.set(node.memberName, usageType);
                console.log(`[APPLIED] AddressPayableUpgrader: Detected MemberAccess→IndexAccess chain: member "${node.memberName}" used in ${usageType}`);
                // Recursively track the base of the IndexAccess as well.
                this.recordVariableFromIndexAccess(baseExpr, usageType);
            }
            // MemberAccess chain (struct.substruct.member pattern)
            else if (baseExpr instanceof MemberAccess) {
                // Record the member name.
                this.structMembersToConvert.set(node.memberName, usageType);
                console.log(`[APPLIED] AddressPayableUpgrader: Detected MemberAccess chain: member "${node.memberName}" used in ${usageType}`);
                // Recursively track the base as well.
                this.recordVariableIfNeeded(baseExpr, usageType);
            }
        }
        
        // IndexAccess case (access to an array element, such as arr[0].transfer())
        // Example: Channels[_lcID].partyAddresses[0].transfer(...)
        if (node instanceof IndexAccess) {
            // Recursively inspect the base expression of the array.
            this.recordVariableFromIndexAccess(node, usageType);
        }

        // FunctionCall case (type conversion: address(contractVar).transfer(), etc.)
        // address(x) is a typeConversion FunctionCall, so recursively track argument x.
        if (node instanceof FunctionCall) {
            if ((node as any).kind === 'typeConversion') {
                for (const arg of node.vArguments) {
                    this.recordVariableIfNeeded(arg, usageType);
                }
            }
            // Pattern C: non-typeConversion function calls that return address
            // Example: getContract("FD.Funder").transfer(_amount)
            // If the function return type contains address, that return type may need to be changed to address payable.
            else {
                const typeStr = (node as any).typeString || '';
                if (typeStr.includes('address') && !typeStr.includes('address payable')) {
                    // Track the referenced function so its return type can be changed to payable.
                    const callExpr = node.vExpression;
                    if (callExpr instanceof Identifier) {
                        const funcRefId = callExpr.referencedDeclaration;
                        if (funcRefId && funcRefId > 0 && this.functionMap.has(funcRefId)) {
                            // Add the function's return VariableDeclaration to the payable conversion targets.
                            const funcDef = this.functionMap.get(funcRefId)!;
                            for (const retParam of funcDef.vReturnParameters.vParameters) {
                                const retTypeStr = retParam.typeString || '';
                                if (retTypeStr.includes('address') && !retTypeStr.includes('address payable')) {
                                    this.payableRequiredVars.set(retParam.id, {
                                        referencedDeclaration: retParam.id,
                                        usageType
                                    });
                                    console.log(`[APPLIED] AddressPayableUpgrader: Detected function return value - change return type of ${callExpr.name}() to address payable (${usageType})`);
                                }
                            }
                        }
                    }
                    // Function call through MemberAccess (contract.func() pattern)
                    else if (callExpr instanceof MemberAccess) {
                        const funcRefId = (callExpr as any).referencedDeclaration;
                        if (funcRefId && funcRefId > 0 && this.functionMap.has(funcRefId)) {
                            const funcDef = this.functionMap.get(funcRefId)!;
                            for (const retParam of funcDef.vReturnParameters.vParameters) {
                                const retTypeStr = retParam.typeString || '';
                                if (retTypeStr.includes('address') && !retTypeStr.includes('address payable')) {
                                    this.payableRequiredVars.set(retParam.id, {
                                        referencedDeclaration: retParam.id,
                                        usageType
                                    });
                                    console.log(`[APPLIED] AddressPayableUpgrader: Detected MemberAccess function return value - change return type of ${callExpr.memberName}() to address payable (${usageType})`);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    
    /**
     * Recursively walk IndexAccess nodes to find and record variable references.
     * Example: Channels[_lcID].partyAddresses[0] → find the declaration source of partyAddresses
     * Example: plyr_[_pID] → track the mapping variable plyr_
     * Example: txs[i] → track the array variable txs
     */
    private recordVariableFromIndexAccess(node: IndexAccess, usageType: PayableRequiredVariable['usageType']): void {
        const baseExpr = node.vBaseExpression;
        
        // MemberAccess case (struct.array[0] pattern)
        if (baseExpr instanceof MemberAccess) {
            // Get the member name (such as partyAddresses).
            const memberName = baseExpr.memberName;
            // Walk the base of the struct.
            const structBase = baseExpr.vExpression;
            
            // In Channels[_lcID].partyAddresses, find Channels.
            if (structBase instanceof IndexAccess) {
                const mappingBase = structBase.vBaseExpression;
                if (mappingBase instanceof Identifier) {
                    const refId = mappingBase.referencedDeclaration;
                    if (refId && refId > 0) {
                        console.log(`[APPLIED] AddressPayableUpgrader: Detected IndexAccess ${memberName} (via mapping) - used in ${usageType}`);
                        this.recordStructMemberForPayable(mappingBase, memberName, usageType);
                    }
                }
            }
            // struct.member pattern (without IndexAccess)
            else if (structBase instanceof Identifier) {
                const refId = structBase.referencedDeclaration;
                if (refId && refId > 0) {
                    console.log(`[APPLIED] AddressPayableUpgrader: Detected IndexAccess ${memberName} (direct struct access) - used in ${usageType}`);
                    this.recordStructMemberForPayable(structBase, memberName, usageType);
                }
            }
        }
        // Simple array case (arr[0].transfer())
        else if (baseExpr instanceof Identifier) {
            const refId = baseExpr.referencedDeclaration;
            if (refId && refId > 0) {
                this.payableRequiredVars.set(refId, {
                    referencedDeclaration: refId,
                    usageType
                });
                console.log(`[APPLIED] AddressPayableUpgrader: Detected array variable ${baseExpr.name} - used in ${usageType}`);
            }
        }
        // Nested IndexAccess case (mapping[key1][key2] pattern)
        else if (baseExpr instanceof IndexAccess) {
            this.recordVariableFromIndexAccess(baseExpr, usageType);
        }
    }
    
    /**
     * Record struct members that need to be converted to address payable.
     */
    private structMembersToConvert: Map<string, PayableRequiredVariable['usageType']> = new Map();
    
    private recordStructMemberForPayable(mappingIdent: Identifier, memberName: string, usageType: PayableRequiredVariable['usageType']): void {
        // Updating struct members requires more involved handling.
        // For now, record the member name so it can be converted later.
        this.structMembersToConvert.set(memberName, usageType);
    }

    /**
     * Check whether the access is msg.sender.
     */
    private isMsgSenderAccess(node: MemberAccess): boolean {
        const base = node.vExpression;
        if (base instanceof Identifier && base.name === 'msg' && node.memberName === 'sender') {
            return true;
        }
        return false;
    }

    /**
     * Phase 2: Change variable declarations to address payable.
     */
    private convertVariableDeclarations(node: ASTNode, context: ASTContext): void {
        // Check VariableDeclaration nodes.
        if (node instanceof VariableDeclaration) {
            if (this.payableRequiredVars.has(node.id) && !this.convertedVars.has(node.id)) {
                this.convertToAddressPayable(node, context);
                this.convertedVars.add(node.id);
                
                // If the initializer is new address[](size), change it to address payable[].
                // VariableDeclarationStatement → read vInitialValue.
                const parent = node.parent;
                if (parent instanceof VariableDeclarationStatement && parent.vInitialValue) {
                    this.convertNewAddressArrayToPayable(parent.vInitialValue);
                }
            }
            
            // Also convert struct members used in transfer/send.
            // For struct variable declarations, convert names recorded in structMembersToConvert.
            if (this.structMembersToConvert.has(node.name)) {
                const typeStr = node.typeString || '';
                // Convert address and address[] types.
                if (typeStr.includes('address') && !typeStr.includes('address payable')) {
                    this.convertToAddressPayable(node, context);
                    console.log(`[APPLIED] AddressPayableUpgrader: Converted struct member ${node.name} - address → address payable`);
                }
            }
        }

        // Recurse into child nodes.
        for (const child of node.children) {
            this.convertVariableDeclarations(child, context);
        }
    }

    /**
     * Convert new address[](size) to new address payable[](size).
     *
     * Change the baseType of vTypeName (ArrayTypeName) inside the NewExpression
     * of FunctionCall (structuredDocumentation=new address[]) to payable.
     *
     * AST structure:
     *   FunctionCall (kind=structCreation, typeString="address[] memory")
     *     NewExpression (typeString="function (uint256) returns (address[] memory)")
     *       ArrayTypeName
     *         ElementaryTypeName (name="address")
     *     Literal (size)
     */
    private convertNewAddressArrayToPayable(expr: ASTNode): void {
        // FunctionCall where kind is structCreation / typeConversion
        if (!(expr instanceof FunctionCall)) return;
        
        const callExpr = expr.vExpression;
        if (!callExpr) return;
        
        // Check for NewExpression (when the solc-typed-ast NewExpression class is present).
        const typeStr = (callExpr as any).typeString || '';
        const exprTypeStr = (expr as any).typeString || '';
        
        // Detect the new address[] pattern.
        // vExpression indicates a new address[] type.
        const isNewAddressArray = 
            (exprTypeStr.includes('address[]') && !exprTypeStr.includes('address payable[]')) ||
            (typeStr.includes('address[]') && !typeStr.includes('address payable[]'));
        
        if (!isNewAddressArray) return;
        
        // Read callExpr.vTypeName (for NewExpression).
        const vTypeName = (callExpr as any).vTypeName;
        if (vTypeName && vTypeName instanceof ArrayTypeName) {
            const baseType = vTypeName.vBaseType;
            if (baseType instanceof ElementaryTypeName && baseType.name === 'address') {
                if ((baseType as any).stateMutability !== 'payable') {
                    (baseType as any).stateMutability = 'payable';
                    (baseType as any).typeString = 'address payable';
                    // Update ArrayTypeName.typeString as well.
                    const arrTypeStr = (vTypeName as any).typeString || '';
                    if (arrTypeStr.includes('address[') && !arrTypeStr.includes('address payable[')) {
                        (vTypeName as any).typeString = arrTypeStr.replace('address[', 'address payable[');
                    }
                    // Update FunctionCall.typeString as well.
                    if (exprTypeStr.includes('address[') && !exprTypeStr.includes('address payable[')) {
                        (expr as any).typeString = exprTypeStr.replace('address[', 'address payable[');
                    }
                    // Update NewExpression.typeString as well.
                    if (typeStr.includes('address[') && !typeStr.includes('address payable[')) {
                        (callExpr as any).typeString = typeStr.replace('address[', 'address payable[');
                    }
                    console.log(
                        `[APPLIED] AddressPayableUpgrader: Converted new address[]() → new address payable[]()`
                    );
                }
            }
        }
    }

    /**
     * Convert a VariableDeclaration to address payable.
     */
    private convertToAddressPayable(varDecl: VariableDeclaration, context: ASTContext): void {
        // Check whether the type is address (skip if it is already payable).
        const typeStr = varDecl.typeString || '';
        
        // Skip if it is already address payable.
        if (typeStr === 'address payable' || typeStr.includes('address payable')) {
            return;
        }
        
        // Skip non-address types (array types and mappings are handled separately).
        const isAddressType = typeStr === 'address' || typeStr.startsWith('address ');
        const isAddressArrayType = typeStr.includes('address[') || typeStr.includes('address )');
        const isMappingWithAddress = typeStr.includes('mapping(') && typeStr.includes('address') && !typeStr.includes('address payable');
        
        if (!isAddressType && !isAddressArrayType && !isMappingWithAddress) {
            return;
        }

        // Change ElementaryTypeName to address payable.
        const typeName = varDecl.vType;
        if (typeName instanceof ElementaryTypeName) {
            // Skip if it is already payable.
            if ((typeName as any).stateMutability === 'payable') {
                return;
            }
            
            if (typeName.name === 'address') {
                // Change stateMutability to payable so ASTWriter emits address payable.
                // Keep name as 'address'; using 'address payable' here would duplicate it.
                (typeName as any).stateMutability = 'payable';
                // Update the typeString.
                (typeName as any).typeString = 'address payable';
            }
        }
        
        // ArrayTypeName case (for example, address[2])
        if (typeName instanceof ArrayTypeName) {
            const baseType = typeName.vBaseType;
            if (baseType instanceof ElementaryTypeName && baseType.name === 'address') {
                if ((baseType as any).stateMutability !== 'payable') {
                    (baseType as any).stateMutability = 'payable';
                    (baseType as any).typeString = 'address payable';
                    // Update ArrayTypeName.typeString as well.
                    const newArrayTypeStr = typeStr.replace('address[', 'address payable[');
                    (typeName as any).typeString = newArrayTypeStr;
                    console.log(`[APPLIED] AddressPayableUpgrader: Converted array type ${typeStr} → ${newArrayTypeStr}`);
                }
            }
        }

        // Mapping case (for example, mapping(uint => address))
        if (typeName instanceof Mapping) {
            const valueType = typeName.vValueType;
            if (valueType instanceof ElementaryTypeName && valueType.name === 'address') {
                if ((valueType as any).stateMutability !== 'payable') {
                    (valueType as any).stateMutability = 'payable';
                    (valueType as any).typeString = 'address payable';
                    // Update Mapping.typeString as well.
                    const newMappingTypeStr = typeStr.replace(/\baddress\)/, 'address payable)');
                    (typeName as any).typeString = newMappingTypeStr;
                    console.log(`[APPLIED] AddressPayableUpgrader: Converted mapping type ${typeStr} → ${newMappingTypeStr}`);
                }
            }
            // mapping(key => address[]) case
            if (valueType instanceof ArrayTypeName) {
                const arrBaseType = valueType.vBaseType;
                if (arrBaseType instanceof ElementaryTypeName && arrBaseType.name === 'address') {
                    if ((arrBaseType as any).stateMutability !== 'payable') {
                        (arrBaseType as any).stateMutability = 'payable';
                        (arrBaseType as any).typeString = 'address payable';
                        const arrTypeStr = (valueType as any).typeString || '';
                        if (arrTypeStr.includes('address[') && !arrTypeStr.includes('address payable[')) {
                            (valueType as any).typeString = arrTypeStr.replace('address[', 'address payable[');
                        }
                        console.log(`[APPLIED] AddressPayableUpgrader: Converted mapping value array type ${typeStr}`);
                    }
                }
            }
        }

        // Update VariableDeclaration.typeString as well.
        if (typeStr === 'address') {
            (varDecl as any).typeString = 'address payable';
        } else if (typeStr.includes('address[') && !typeStr.includes('address payable[')) {
            (varDecl as any).typeString = typeStr.replace('address[', 'address payable[');
        } else if (typeStr.includes('mapping(') && typeStr.includes('address') && !typeStr.includes('address payable')) {
            // mapping(uint256 => address) → mapping(uint256 => address payable)
            // Replace the last address in the value portion with address payable.
            const lastAddressIdx = typeStr.lastIndexOf('address');
            if (lastAddressIdx >= 0) {
                const newTypeStr = typeStr.substring(0, lastAddressIdx) + 'address payable' + typeStr.substring(lastAddressIdx + 'address'.length);
                (varDecl as any).typeString = newTypeStr;
            }
        }

        const info = this.payableRequiredVars.get(varDecl.id);
        console.log(
            `[APPLIED] AddressPayableUpgrader: ${varDecl.name}: ${typeStr} → address payable ` +
            `(used in ${info?.usageType || 'struct member'})`
        );
    }
}
