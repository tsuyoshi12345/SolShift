/**
 * Upgrader that rewrites implicit contract-to-address conversions into explicit ones.
 *
 * Starting in Solidity 0.5, implicit conversion from contract types to address
 * is no longer allowed. When a location expects address and the code passes a
 * contract value, it must be wrapped explicitly with address().
 *
 * Example conversions:
 *   return this;              -> return address(this);
 *   return self;              -> return address(self);
 *   address a = this;         -> address a = address(this);
 *   address a = myContract;   -> address a = address(myContract);
 *
 * Note: MemberAccess cases such as c.transfer() are handled in
 * contract-address-member.ts.
 */
import {
    ASTContext,
    ASTNode,
    Return,
    FunctionDefinition,
    Identifier,
    FunctionCall,
    FunctionCallKind,
    VariableDeclaration,
    VariableDeclarationStatement,
    Assignment,
    ExpressionStatement,
    BinaryOperation,
    IndexAccess,
    MemberAccess,
    SourceUnit,
    EventDefinition,
    ContractDefinition,
    ContractKind,
    ASTNodeFactory,
    UsingForDirective
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';

export class ContractToAddressUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'ContractToAddressUpgrader';
    readonly description = 'Make implicit contract-to-address conversions explicit with address()';

    /**
     * Map of contracts and library names that need an additional
     * `using Lib for address` declaration after wrapping a using-for receiver
     * with address().
     * key: ContractDefinition.id, value: Set<libraryName>
     */
    private pendingUsingForAddress: Map<number, { contract: ContractDefinition; libraries: Set<string> }> = new Map();

    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node instanceof SourceUnit;
    }

    process(sourceUnit: SourceUnit, context: ASTContext): void {
        // Clear the pending map.
        this.pendingUsingForAddress.clear();

        // Walk the AST, including wrapping library member access receivers.
        this.walkNodes(sourceUnit, context);

        // If any library receivers were wrapped with address(), add the matching
        // using Lib for address declaration to the contract.
        if (this.pendingUsingForAddress.size > 0) {
            const factory = new ASTNodeFactory(context);
            for (const [, entry] of this.pendingUsingForAddress) {
                for (const libName of entry.libraries) {
                    this.addUsingForAddress(entry.contract, libName, factory, sourceUnit);
                }
            }
        }
    }

    private walkNodes(node: ASTNode, context: ASTContext): void {
        if (node instanceof Return) {
            this.processReturn(node, context);
        } else if (node instanceof VariableDeclarationStatement) {
            this.processVariableDeclaration(node, context);
        } else if (node instanceof VariableDeclaration) {
            this.processStateVariable(node, context);
        } else if (node instanceof Assignment) {
            this.processAssignment(node, context);
        } else if (node instanceof FunctionCall) {
            this.processFunctionCall(node, context);
        } else if (node instanceof BinaryOperation) {
            this.processBinaryOperation(node, context);
        } else if (node instanceof IndexAccess) {
            this.processIndexAccess(node, context);
        }
        // MemberAccess: using-for library calls.
        // _fromToken.asmApprove(...) -> address(_fromToken).asmApprove(...)
        // Exclude transfer/send/balance and similar members handled in
        // contract-address-member.ts.
        if (node instanceof MemberAccess) {
            this.processLibraryMemberAccess(node, context);
        }
        for (const child of node.children) {
            this.walkNodes(child, context);
        }
    }

    /**
        * Process Return statements.
        * return this; -> return address(this);
     */
    private processReturn(node: Return, context: ASTContext): void {
        const returnExpr = node.vExpression;
        if (!returnExpr) {
            return;
        }

        // Skip values already wrapped with address().
        if (this.isAddressConversion(returnExpr)) {
            return;
        }

        // Check whether the returned expression has a contract type.
        const exprType = returnExpr.typeString || '';
        if (!this.isContractType(exprType)) {
            return;
        }

        // Inspect the parent function definition to get the return type.
        const funcDef = this.findParentFunction(node);
        if (!funcDef) {
            return;
        }

        // Check whether the return value is expected to be address-typed.
        if (!this.expectsAddressReturn(funcDef)) {
            return;
        }

        // Wrap with address(expr).
        const addressCall = this.createAddressConversion(returnExpr, context);
        if (addressCall) {
            (node as any).vExpression = addressCall;
            addressCall.parent = node;
            
            console.log(`[ContractToAddress] return ${this.getExpressionName(returnExpr)} -> return address(...)`);
        }
    }

    /**
     * Process local variable declarations.
     * address a = this; -> address a = address(this);
     */
    private processVariableDeclaration(node: VariableDeclarationStatement, context: ASTContext): void {
        const initialValue = node.vInitialValue;
        if (!initialValue) {
            return;
        }

        // Skip values already wrapped with address().
        if (this.isAddressConversion(initialValue)) {
            return;
        }

        // Check whether the initializer is contract-typed.
        const exprType = initialValue.typeString || '';
        if (!this.isContractType(exprType)) {
            return;
        }

        // Check whether the declared variable type is address.
        const declarations = node.vDeclarations;
        if (declarations.length !== 1) {
            return;
        }

        const decl = declarations[0];
        const varType = decl.typeString || '';
        if (!varType.includes('address')) {
            return;
        }

        // Wrap with address(expr).
        const addressCall = this.createAddressConversion(initialValue, context);
        if (addressCall) {
            (node as any).vInitialValue = addressCall;
            addressCall.parent = node;
            
            console.log(`[ContractToAddress] ${decl.name} = ${this.getExpressionName(initialValue)} -> address(...)`);
        }
    }

    /**
     * Process state variable initializers.
     * address internal myAddress = this; -> address internal myAddress = address(this);
     */
    private processStateVariable(node: VariableDeclaration, context: ASTContext): void {
        // Only handle state variables.
        if (!node.stateVariable) {
            return;
        }

        const initialValue = (node as any).vValue;
        if (!initialValue) {
            return;
        }

        // Skip values already wrapped with address().
        if (this.isAddressConversion(initialValue)) {
            return;
        }

        // Check whether the initializer is contract-typed.
        const exprType = initialValue.typeString || '';
        if (!this.isContractType(exprType)) {
            return;
        }

        // Check whether the variable type is address.
        const varType = node.typeString || '';
        if (!varType.includes('address')) {
            return;
        }

        // Wrap with address(expr).
        const addressCall = this.createAddressConversion(initialValue, context);
        if (addressCall) {
            (node as any).vValue = addressCall;
            addressCall.parent = node;
            
            console.log(`[ContractToAddress] state variable ${node.name} = ${this.getExpressionName(initialValue)} -> address(...)`);
        }
    }

    /**
     * Process assignments.
     * a = this; (where a is address) -> a = address(this);
     */
    private processAssignment(node: Assignment, context: ASTContext): void {
        const rightSide = node.vRightHandSide;
        if (!rightSide) {
            return;
        }

        // Skip values already wrapped with address().
        if (this.isAddressConversion(rightSide)) {
            return;
        }

        // Check whether the right-hand side is contract-typed.
        const exprType = rightSide.typeString || '';
        if (!this.isContractType(exprType)) {
            return;
        }

        // Check whether the left-hand side is address-typed.
        const leftSide = node.vLeftHandSide;
        const leftType = leftSide.typeString || '';
        if (!leftType.includes('address')) {
            return;
        }

        // Wrap with address(expr).
        const addressCall = this.createAddressConversion(rightSide, context);
        if (addressCall) {
            (node as any).vRightHandSide = addressCall;
            addressCall.parent = node;
            
            console.log(`[ContractToAddress] assignment = ${this.getExpressionName(rightSide)} -> address(...)`);
        }
    }

    /**
     * Check whether a typeString represents a contract type.
     */
    private isContractType(typeStr: string): boolean {
        if (!typeStr) return false;
        
        // "contract ContractName" form
        if (typeStr.startsWith('contract ')) return true;
        
        // "interface InterfaceName" form
        if (typeStr.startsWith('interface ')) return true;

        // "library LibraryName" form
        if (typeStr.startsWith('library ')) return true;

        return false;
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
        * Find the parent FunctionDefinition.
     */
    private findParentFunction(node: ASTNode): FunctionDefinition | null {
        let current: ASTNode | undefined = node.parent;
        while (current) {
            if (current instanceof FunctionDefinition) {
                return current;
            }
            current = current.parent;
        }
        return null;
    }

    /**
        * Check whether the function expects an address return value.
     */
    private expectsAddressReturn(funcDef: FunctionDefinition): boolean {
        const returnParams = funcDef.vReturnParameters;
        if (!returnParams || returnParams.vParameters.length === 0) {
            return false;
        }

        // Check the type of the first return parameter.
        const firstReturn = returnParams.vParameters[0];
        const returnType = firstReturn.typeString || '';
        
        return returnType.includes('address');
    }

    /**
        * Get a human-readable expression name for logging.
     */
    private getExpressionName(expr: ASTNode): string {
        if (expr instanceof Identifier) {
            return expr.name;
        }
        if ((expr as any).name) {
            return (expr as any).name;
        }
        return expr.type;
    }

    /**
        * Create the FunctionCall for address(expr).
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
                -1  // Built-in
            );
            context.register(addressIdentifier);

            // Create the type conversion FunctionCall to address.
            const addressConversion = new FunctionCall(
                nextId++,
                innerExpr.src || '0:0:0',
                'address',  // typeString
                't_address',
                FunctionCallKind.TypeConversion,
                addressIdentifier,
                [innerExpr as any]
            );
            
            // Update parent pointers for the original expression.
            (innerExpr as any).parent = addressConversion;
            addressIdentifier.parent = addressConversion;
            
            context.register(addressConversion);
            
            return addressConversion;
        } catch (e) {
            console.warn(`ContractToAddressUpgrader: Failed to create address() wrapper: ${e}`);
            return null;
        }
    }

    /**
     * Process function call arguments.
     * Wrap contract-typed arguments with address() only when the parameter
     * expects address.
     *
     * Important: skip cases where the callee expects a contract or interface
     * type. That includes struct constructor fields and contract-typed params.
     */
    private processFunctionCall(node: FunctionCall, context: ASTContext): void {
        // Skip TypeConversion calls such as address() to avoid infinite loops.
        if (node.kind === FunctionCallKind.TypeConversion) {
            return;
        }

        // Get expected parameter types from the callee definition.
        // For StructConstructorCall, use struct field types instead.
        const expectedParamTypes = node.kind === FunctionCallKind.StructConstructorCall
            ? this.getStructFieldTypes(node)
            : this.getExpectedParamTypes(node);

        // Determine whether this is a using-for library call and compute the
        // parameter offset.
        // Example: using SafeERC20 for ERC20;
        // token.staticBalanceOf(this) -> library signature is
        // staticBalanceOf(ERC20 _token, address _owner)
        // so explicit args [this] map to params[1], hence paramOffset = 1.
        const paramOffset = this.getUsingForParamOffset(node);

        // Process arguments in order.
        const args = node.vArguments;
        
        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            
            // Skip values already wrapped with address().
            if (this.isAddressConversion(arg)) {
                continue;
            }

            // Check whether the argument is contract-typed.
            const argType = arg.typeString || '';
            if (!this.isContractType(argType)) {
                continue;
            }

            // If parameter types are known, require the real parameter slot to be address-typed.
            // paramIndex = i + paramOffset aligns with the actual parameter position.
            const paramIndex = i + paramOffset;
            if (expectedParamTypes && paramIndex < expectedParamTypes.length) {
                const expectedType = expectedParamTypes[paramIndex];
                // Contract/interface parameters need no conversion.
                if (this.isContractType(expectedType)) {
                    continue;
                }
                // Parameters that are not address-typed need no conversion.
                if (!expectedType.includes('address')) {
                    continue;
                }
            }
            // If parameter types are unknown, resolution may have failed for
            // emit, array.push, or library calls.
            // For new ContractName(...), skip to avoid over-converting values
            // that likely target contract-typed constructor parameters.
            if (!expectedParamTypes) {
                // Avoid over-conversion for constructor calls.
                if (this.isNewExpression(node)) {
                    continue;
                }
            }
            // In the remaining cases, wrap contract-typed arguments with address().
            // StructConstructorCall was already handled separately, so this is safe.

            console.log(`[ContractToAddress] wrapped function argument ${this.getExpressionName(arg)} with address() (paramOffset=${paramOffset})`);
            const converted = this.createAddressConversion(arg, context);
            if (converted) {
                args[i] = converted;
                converted.parent = node;
            }
        }
    }

    /**
        * For using-for library calls, return the parameter list offset.
        * The first library parameter is the implicit receiver, so explicit args
        * map starting from params[1].
     *
    * Example: using SafeERC20 for ERC20;
     *     token.staticBalanceOf(this)
     *     → SafeERC20.staticBalanceOf(ERC20 _token, address _owner)
     *     → args[0] = this → params[1] = address _owner (offset=1)
     */
    private getUsingForParamOffset(node: FunctionCall): number {
        try {
            const expr = node.vExpression;
            if (!(expr instanceof MemberAccess)) return 0;

            const refDecl = (expr as any).vReferencedDeclaration;
            if (!refDecl || !(refDecl instanceof FunctionDefinition)) return 0;

            // Check whether the referenced function belongs to a library.
            const parentDef = refDecl.parent;
            if (!parentDef || !(parentDef instanceof ContractDefinition)) return 0;
            if (parentDef.kind !== ContractKind.Library) return 0;

            // using-for library call: the first parameter is the implicit receiver.
            return 1;
        } catch {
            return 0;
        }
    }

    /**
     * Determine whether the FunctionCall is a new-expression constructor call.
     * For new ContractName(...), vExpression is often an Identifier with a
     * typeString like "type(contract X)".
     */
    private isNewExpression(node: FunctionCall): boolean {
        try {
            const expr = node.vExpression;
            if (!expr) return false;

            // For new-expressions, typeString often has the form "type(contract X)".
            const ts = expr.typeString || '';
            if (ts.startsWith('type(contract ') || ts.startsWith('type(interface ')) {
                return true;
            }

            // vExpression may also be a NewExpression node.
            if (expr.constructor?.name === 'NewExpression') {
                return true;
            }

            return false;
        } catch {
            return false;
        }
    }

    /**
     * Process BinaryOperation comparison expressions.
     * contract != address(0) -> address(contract) != address(0)
     */
    private processBinaryOperation(node: BinaryOperation, context: ASTContext): void {
        const op = node.operator;
        // Only handle == and !=.
        if (op !== '==' && op !== '!=') {
            return;
        }

        const left = node.vLeftExpression;
        const right = node.vRightExpression;
        const leftType = left.typeString || '';
        const rightType = right.typeString || '';

        // Left side is contract-typed, right side is address-like -> wrap the left side.
        if (this.isContractType(leftType) && this.isAddressLikeType(rightType)) {
            if (!this.isAddressConversion(left)) {
                const converted = this.createAddressConversion(left, context);
                if (converted) {
                    (node as any).vLeftExpression = converted;
                    converted.parent = node;
                    console.log(`[ContractToAddress] BinaryOp left side ${this.getExpressionName(left)} -> address(...)`);
                }
            }
        }
        // Right side is contract-typed, left side is address-like -> wrap the right side.
        else if (this.isContractType(rightType) && this.isAddressLikeType(leftType)) {
            if (!this.isAddressConversion(right)) {
                const converted = this.createAddressConversion(right, context);
                if (converted) {
                    (node as any).vRightExpression = converted;
                    converted.parent = node;
                    console.log(`[ContractToAddress] BinaryOp right side ${this.getExpressionName(right)} -> address(...)`);
                }
            }
        }
        // If both sides are contract-typed, wrap both with address().
        else if (this.isContractType(leftType) && this.isContractType(rightType)) {
            if (!this.isAddressConversion(left)) {
                const convertedLeft = this.createAddressConversion(left, context);
                if (convertedLeft) {
                    (node as any).vLeftExpression = convertedLeft;
                    convertedLeft.parent = node;
                }
            }
            if (!this.isAddressConversion(right)) {
                const convertedRight = this.createAddressConversion(right, context);
                if (convertedRight) {
                    (node as any).vRightExpression = convertedRight;
                    convertedRight.parent = node;
                }
            }
        }
    }

    /**
        * Process IndexAccess expressions.
        * balances[this] -> balances[address(this)]
        * This applies when a mapping(address => ...) key is given a contract value.
     */
    private processIndexAccess(node: IndexAccess, context: ASTContext): void {
        const indexExpr = node.vIndexExpression;
        if (!indexExpr) {
            return;
        }

        // Skip values already wrapped with address().
        if (this.isAddressConversion(indexExpr)) {
            return;
        }

        // Check whether the index expression is contract-typed.
        const indexType = indexExpr.typeString || '';
        if (!this.isContractType(indexType)) {
            return;
        }

        // Infer whether the mapping key is address-typed from the base type.
        // For mapping(address => ...), the base typeString follows the
        // "mapping(address => ...)" form.
        const baseType = node.vBaseExpression.typeString || '';
        const expectsAddress = baseType.includes('mapping(address') || 
                               baseType.includes('mapping(address payable');
        
        if (!expectsAddress) {
            return;
        }

        const converted = this.createAddressConversion(indexExpr, context);
        if (converted) {
            (node as any).vIndexExpression = converted;
            converted.parent = node;
            console.log(`[ContractToAddress] IndexAccess key ${this.getExpressionName(indexExpr)} -> address(...)`);
        }
    }

    /**
     * Get the parameter type list expected by a function call.
     */
    private getExpectedParamTypes(node: FunctionCall): string[] | null {
        try {
            const expr = node.vExpression;
            
            // Function reference through Identifier.
            if (expr instanceof Identifier) {
                const refDecl = (expr as any).vReferencedDeclaration;
                if (refDecl && refDecl instanceof FunctionDefinition) {
                    return refDecl.vParameters.vParameters.map((p: any) => p.typeString || '');
                }
                // EventDefinition case: emit EventName(args)
                if (refDecl && refDecl instanceof EventDefinition) {
                    return refDecl.vParameters.vParameters.map((p: any) => p.typeString || '');
                }
            }
            
            // Function reference through MemberAccess: obj.func().
            if (expr instanceof MemberAccess) {
                const refDecl = (expr as any).vReferencedDeclaration;
                if (refDecl && refDecl instanceof FunctionDefinition) {
                    return refDecl.vParameters.vParameters.map((p: any) => p.typeString || '');
                }
                // EventDefinition case.
                if (refDecl && refDecl instanceof EventDefinition) {
                    return refDecl.vParameters.vParameters.map((p: any) => p.typeString || '');
                }
            }

            // Chained calls such as .value() where node.vExpression is a FunctionCall.
            // Example pattern: f.value(x)()
            if (expr instanceof FunctionCall) {
                // Walk inward to the original function.
                const innerExpr = expr.vExpression;
                if (innerExpr instanceof MemberAccess) {
                    const innerRefDecl = (innerExpr as any).vReferencedDeclaration;
                    if (innerRefDecl && innerRefDecl instanceof FunctionDefinition) {
                        return innerRefDecl.vParameters.vParameters.map((p: any) => p.typeString || '');
                    }
                }
            }

            // NewExpression case: get constructor parameters for new Contract(...).
            // AST shape: FunctionCall.vExpression = NewExpression
            //   NewExpression.vTypeName = UserDefinedTypeName
            //     UserDefinedTypeName.vReferencedDeclaration = ContractDefinition
            if (expr.constructor?.name === 'NewExpression') {
                const vTypeName = (expr as any).vTypeName;
                if (vTypeName) {
                    let contractDef: ContractDefinition | undefined;
                    // Via vReferencedDeclaration.
                    const vRefDecl = (vTypeName as any).vReferencedDeclaration;
                    if (vRefDecl && vRefDecl instanceof ContractDefinition) {
                        contractDef = vRefDecl;
                    }
                    // Fallback through referencedDeclaration numeric ID.
                    if (!contractDef) {
                        const refId = (vTypeName as any).referencedDeclaration;
                        if (typeof refId === 'number' && refId > 0) {
                            // Search the SourceUnit for the contract.
                            const root = node.root;
                            if (root instanceof SourceUnit) {
                                contractDef = root.vContracts.find(c => c.id === refId);
                            }
                        }
                    }
                    if (contractDef) {
                        // Find the constructor.
                        let ctor = contractDef.vFunctions.find(
                            fn => fn.isConstructor || (fn as any).kind === 'constructor'
                        );
                        // v0.4 style: function name equals contract name.
                        if (!ctor) {
                            ctor = contractDef.vFunctions.find(fn => fn.name === contractDef!.name);
                        }
                        if (ctor) {
                            return ctor.vParameters.vParameters.map((p: any) => p.typeString || '');
                        }
                    }
                }
            }

            // MemberAccess case for array push().
            // logos.push(logoAddress) - if logos is Logo[], the argument expects a contract type.
            if (expr instanceof MemberAccess && (expr as any).memberName === 'push') {
                const baseType = (expr as any).vExpression?.typeString || '';
                // For array types such as "contract X[]" or
                // "contract X[] storage ref", return the element type.
                const arrayMatch = baseType.match(/^(contract \S+)\[\]/);
                if (arrayMatch) {
                    return [arrayMatch[1]];
                }
            }

            return null;
        } catch (e) {
            return null;
        }
    }

    /**
     * Get the expected field types for a StructConstructorCall.
     * For a call like CurrencyStruct({name: "x", mmAddress: newMarketMaker}),
     * return the field types from the struct definition.
     */
    private getStructFieldTypes(node: FunctionCall): string[] | null {
        try {
            const expr = node.vExpression;
            // Resolve the referenced struct.
            if (expr instanceof Identifier) {
                const refDecl = (expr as any).vReferencedDeclaration;
                if (refDecl && refDecl.constructor?.name === 'StructDefinition') {
                    const members = (refDecl as any).vMembers;
                    if (members) {
                        // For named arguments, align with the fieldNames order.
                        const fieldNames = (node as any).fieldNames;
                        if (fieldNames && fieldNames.length > 0) {
                            return fieldNames.map((name: string) => {
                                const member = members.find((m: any) => m.name === name);
                                return member?.typeString || '';
                            });
                        }
                        // Positional arguments.
                        return members.map((m: any) => m.typeString || '');
                    }
                }
            }
            return null;
        } catch (e) {
            return null;
        }
    }

    /**
     * Process using-for library calls.
     * If a call such as _fromToken.asmApprove(target, 0) resolves to a library
     * function whose first implicit receiver parameter expects address, rewrite
     * it to address(_fromToken).asmApprove(target, 0).
     */
    private processLibraryMemberAccess(node: MemberAccess, context: ASTContext): void {
        const expr = node.vExpression;
        if (!expr) return;

        // Skip receivers already wrapped with address().
        if (this.isAddressConversion(expr)) return;

        // Check whether the receiver is contract-typed.
        const exprType = expr.typeString || '';
        if (!this.isContractType(exprType)) return;

        // Exclude address members handled by contract-address-member.ts.
        const ADDRESS_MEMBERS = new Set(['transfer', 'send', 'balance', 'call', 'delegatecall', 'staticcall', 'code', 'codehash']);
        if (ADDRESS_MEMBERS.has(node.memberName)) return;

        // Only handle method calls where this MemberAccess is the call target.
        // Ignore plain property access.
        const parentCall = node.parent;
        if (!(parentCall instanceof FunctionCall) || parentCall.vExpression !== node) return;

        // Strategy 1: resolve the library function from vReferencedDeclaration.
        const refDecl = (node as any).vReferencedDeclaration;
        if (refDecl && refDecl instanceof FunctionDefinition) {
            const parentContract = refDecl.parent;
            if (parentContract && parentContract instanceof ContractDefinition && parentContract.kind === ContractKind.Library) {
                // Check whether the first implicit receiver parameter expects address.
                const params = refDecl.vParameters?.vParameters;
                if (params && params.length > 0) {
                    const firstParamType = params[0].typeString || '';
                    if (firstParamType.includes('address') && !this.isContractType(firstParamType)) {
                        this.wrapLibraryReceiver(node, expr, parentContract.name, context);
                        return;
                    }
                }
                // If the first parameter expects a contract type, no conversion is needed.
                return;
            }
        }

        // Strategy 2: fallback when vReferencedDeclaration cannot be resolved.
        // Search the enclosing contract's using-for directives to find the library and function.
        const enclosingContract = this.findParentContract(node);
        if (!enclosingContract) return;

        const libInfo = this.findLibraryFunctionFromUsingFor(enclosingContract, exprType, node.memberName);
        if (!libInfo) return;

        // Check whether the first implicit receiver parameter expects address.
        if (libInfo.firstParamType.includes('address') && !this.isContractType(libInfo.firstParamType)) {
            this.wrapLibraryReceiver(node, expr, libInfo.libraryName, context);
        }
    }

    /**
     * Wrap the receiver of a using-for library call with address() and record
     * that a matching using Lib for address declaration needs to be added.
     */
    private wrapLibraryReceiver(node: MemberAccess, expr: ASTNode, libraryName: string, context: ASTContext): void {
        const addressCall = this.createAddressConversion(expr, context);
        if (addressCall) {
            (node as any).vExpression = addressCall;
            addressCall.parent = node;
            console.log(`[ContractToAddress] library function ${node.memberName}: receiver ${this.getExpressionName(expr)} -> address(...)`);

            // Record the need to add using Lib for address.
            const enclosingContract = this.findParentContract(node);
            if (enclosingContract) {
                const entry = this.pendingUsingForAddress.get(enclosingContract.id) || { contract: enclosingContract, libraries: new Set<string>() };
                entry.libraries.add(libraryName);
                this.pendingUsingForAddress.set(enclosingContract.id, entry);
            }
        }
    }

    /**
        * Fallback for searching library functions via using-for directives.
        * Walk using X for Y directives in the contract and find a function with the
        * requested member name.
     */
    private findLibraryFunctionFromUsingFor(
        contract: ContractDefinition,
        receiverType: string,
        memberName: string
    ): { libraryName: string; firstParamType: string } | null {
        try {
            // Walk using-for directives on the contract and its base contracts.
            const contractsToCheck = [contract, ...this.getLinearizedBaseContracts(contract)];

            for (const c of contractsToCheck) {
                for (const child of c.children) {
                    if (!(child instanceof UsingForDirective)) continue;

                    // Get the library reference.
                    const libRef = child.vLibraryName;
                    if (!libRef) continue;

                    // Resolve the library ContractDefinition.
                    const libDecl = (libRef as any).vReferencedDeclaration;
                    if (!libDecl || !(libDecl instanceof ContractDefinition)) continue;
                    if (libDecl.kind !== ContractKind.Library) continue;

                    // Look for a function with the requested memberName.
                    for (const libChild of libDecl.children) {
                        if (!(libChild instanceof FunctionDefinition)) continue;
                        if (libChild.name !== memberName) continue;

                        const params = libChild.vParameters?.vParameters;
                        if (!params || params.length === 0) continue;

                        return {
                            libraryName: libDecl.name,
                            firstParamType: params[0].typeString || ''
                        };
                    }
                }
            }

            return null;
        } catch {
            return null;
        }
    }

    /**
     * Get the list of linearized base contracts.
     */
    private getLinearizedBaseContracts(contract: ContractDefinition): ContractDefinition[] {
        try {
            const bases: ContractDefinition[] = [];
            // Use vLinearizedBaseContracts when available.
            const linearized = (contract as any).vLinearizedBaseContracts;
            if (Array.isArray(linearized)) {
                for (const base of linearized) {
                    if (base instanceof ContractDefinition && base.id !== contract.id) {
                        bases.push(base);
                    }
                }
            }
            return bases;
        } catch {
            return [];
        }
    }

    /**
        * Find the parent ContractDefinition.
     */
    private findParentContract(node: ASTNode): ContractDefinition | null {
        let current: ASTNode | undefined = node.parent;
        while (current) {
            if (current instanceof ContractDefinition) {
                return current;
            }
            current = current.parent;
        }
        return null;
    }

    /**
        * Add a `using Lib for address` directive to the contract.
        * Skip it if the same directive already exists.
     */
    private addUsingForAddress(
        contract: ContractDefinition,
        libraryName: string,
        factory: ASTNodeFactory,
        sourceUnit: SourceUnit
    ): void {
        // Check whether using Lib for address already exists.
        const existingDirectives = contract.children.filter(
            (node): node is UsingForDirective => node instanceof UsingForDirective
        );
        for (const directive of existingDirectives) {
            const dirLibName = this.getDirectiveLibraryName(directive);
            const dirTypeName = this.getDirectiveTypeName(directive);
            if (dirLibName === libraryName && dirTypeName === 'address') {
                console.log(`[ContractToAddress] using ${libraryName} for address already exists (skip)`);
                return;
            }
        }

        try {
            // Find the library ContractDefinition.
            let libraryRefId = -1;
            for (const child of sourceUnit.children) {
                if (child instanceof ContractDefinition && child.kind === ContractKind.Library && child.name === libraryName) {
                    libraryRefId = child.id;
                    break;
                }
            }

            // Create the library name IdentifierPath.
            const libraryPath = factory.makeIdentifierPath(
                libraryName,
                libraryRefId,
                undefined
            );

            // Create the ElementaryTypeName for address.
            const addressTypeName = factory.makeElementaryTypeName(
                'address',     // typeString
                undefined,     // typeIdentifier
                'address',     // name
                'nonpayable'   // stateMutability
            );

            // Create the UsingForDirective.
            const usingDirective = factory.makeUsingForDirective(
                false,           // isGlobal
                libraryPath,     // libraryName
                undefined,       // functionList
                addressTypeName  // typeName
            );

            // Set parent pointers.
            (libraryPath as any).parent = usingDirective;
            (addressTypeName as any).parent = usingDirective;
            (usingDirective as any).parent = contract;

            // Insert it at the beginning of the contract.
            const children = (contract as any).children as ASTNode[];
            if (Array.isArray(children)) {
                children.unshift(usingDirective);
            } else {
                contract.appendChild(usingDirective);
            }

            console.log(`[ContractToAddress] added using ${libraryName} for address to ${contract.name}`);
        } catch (e) {
            console.warn(`[ContractToAddress] Failed to add using ${libraryName} for address: ${e}`);
        }
    }

    /**
     * Get the library name from a UsingForDirective.
     */
    private getDirectiveLibraryName(directive: UsingForDirective): string | undefined {
        if (directive.vLibraryName) {
            if ((directive.vLibraryName as any).name) {
                return (directive.vLibraryName as any).name;
            }
            if ((directive.vLibraryName as any).namePath) {
                return (directive.vLibraryName as any).namePath;
            }
            // Extract from typeString.
            const ts = (directive.vLibraryName as any).typeString || '';
            const match = ts.match(/library\s+(\w+)/);
            if (match) return match[1];
        }
        return undefined;
    }

    /**
        * Get the target type name from a UsingForDirective.
     */
    private getDirectiveTypeName(directive: UsingForDirective): string {
        if (directive.vTypeName) {
            return directive.vTypeName.typeString || (directive.vTypeName as any).name || '*';
        }
        return '*';
    }

    /**
        * Check whether the type is address-like, for one side of a comparison.
     */
    private isAddressLikeType(typeStr: string): boolean {
        if (!typeStr) return false;
        return typeStr === 'address' || 
               typeStr === 'address payable' ||
               typeStr.includes('address');
    }
}
