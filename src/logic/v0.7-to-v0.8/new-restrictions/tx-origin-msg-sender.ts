/**
 * TxOrigin/MsgSender Type Upgrader (AST Node Structure Change Version)
 *
 * In Solidity 0.8, the types of tx.origin and msg.sender changed from address payable to address.
 * Wherever they are used as address payable, they must be wrapped explicitly with payable().
 *
 * This version analyzes only the AST node structure rather than the source code
 * to detect conversion targets and make sure ASTWriter can generate the correct source code.
 *
 * Conversion examples:
 *   tx.origin.transfer(amount)  → payable(tx.origin).transfer(amount)
 *   msg.sender.send(amount)     → payable(msg.sender).send(amount)
 *   address payable owner = msg.sender; → address payable owner = payable(msg.sender);
 *   owner = msg.sender;         → owner = payable(msg.sender); (owner has type address payable)
 *   foo(msg.sender);            → foo(payable(msg.sender)); (parameter type is address payable)
 *   return msg.sender;          → return payable(msg.sender); (return type is address payable)
 *   BetFixture(msg.sender, ...) → BetFixture(payable(msg.sender), ...) (struct field is address payable)
 *   mapping[key] = msg.sender;  → mapping[key] = payable(msg.sender); (value type is address payable)
 *   arr.push(msg.sender);       → arr.push(payable(msg.sender)); (array type is address payable[])
 *   cond ? msg.sender : other   → cond ? payable(msg.sender) : other (context expects address payable)
 *
 * Detection priority:
 *   1. Find msg.sender.transfer / msg.sender.send → replace with payable(msg.sender)
 *   2. Find msg.sender where an address payable is expected → replace with payable(msg.sender)
 */

import {
    SourceUnit,
    MemberAccess,
    FunctionCall,
    FunctionDefinition,
    VariableDeclaration,
    Assignment,
    ASTNode,
    ASTContext,
    Expression,
    Identifier
} from 'solc-typed-ast';
import { BaseASTUpgrader } from '../../base';
import { wrapExpressionWithPayable, isAlreadyWrappedWithPayable } from '../../helpers/payable-wrap';

/** Method names available only on payable addresses. */
const PAYABLE_METHODS = new Set(['transfer', 'send']);

/** Definitions of the target global variables. */
const TARGET_GLOBALS = [
    { memberName: 'sender', identifierName: 'msg', fullName: 'msg.sender' },
    { memberName: 'origin', identifierName: 'tx', fullName: 'tx.origin' }
];

interface ConversionTarget {
    node: MemberAccess;
    reason: string;
}

export class TxOriginMsgSenderUpgrader extends BaseASTUpgrader<SourceUnit> {
    readonly name = 'txOriginMsgSender';
    readonly description = 'Wrap tx.origin/msg.sender with payable() when used as address payable (AST Node Change)';

    private context: ASTContext | null = null;
    private convertedCount: number = 0;

    /**
     * Support SourceUnit nodes only.
     */
    isSupportedNode(node: ASTNode): node is SourceUnit {
        return node.type === 'SourceUnit';
    }

    /**
     * Check whether a MemberAccess represents msg.sender or tx.origin using AST structure only.
     * 
     * AST structure of msg.sender:
     *   MemberAccess {
     *     memberName: 'sender',
     *     vExpression: Identifier { name: 'msg' }
     *   }
     * 
     * AST structure of tx.origin:
     *   MemberAccess {
     *     memberName: 'origin',
     *     vExpression: Identifier { name: 'tx' }
     *   }
     */
    private isTargetGlobalAccess(memberAccess: MemberAccess): string | null {
        const expr = memberAccess.vExpression;
        
        // Ensure vExpression is an Identifier.
        if (!expr || expr.type !== 'Identifier') {
            return null;
        }
        
        const identifier = expr as Identifier;
        
        // Match against the target globals.
        for (const target of TARGET_GLOBALS) {
            if (memberAccess.memberName === target.memberName && 
                identifier.name === target.identifierName) {
                return target.fullName;
            }
        }
        
        return null;
    }

    /**
     * Detect tx.origin/msg.sender when used as the base of a payable-only method call.
     * Example: tx.origin.transfer(amount), msg.sender.send(amount)
     */
    private collectPayableMethodCalls(
        sourceUnit: SourceUnit
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        // Search MemberAccess nodes.
        const memberAccesses = sourceUnit.getChildrenByType(MemberAccess);
        
        for (const ma of memberAccesses) {
            // Check whether this is a payable-only method such as transfer or send.
            if (!PAYABLE_METHODS.has(ma.memberName)) {
                continue;
            }

            // Check whether vExpression is MemberAccess and represents tx.origin or msg.sender.
            const expr = ma.vExpression;
            if (expr && expr.type === 'MemberAccess') {
                const innerMa = expr as MemberAccess;
                const globalName = this.isTargetGlobalAccess(innerMa);
                if (globalName) {
                    // Make sure it is not already wrapped.
                    if (!isAlreadyWrappedWithPayable(innerMa)) {
                        targets.push({
                            node: innerMa,
                            reason: `${globalName}.${ma.memberName}()`
                        });
                    }
                }
            }
        }

        return targets;
    }

    /**
     * Detect use inside the value option of FunctionCallOptions.
     * Example: in addr.call{value: 1 ether}(""), addr is tx.origin/msg.sender
     */
    private collectCallValueUsage(
        sourceUnit: SourceUnit
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        // Search FunctionCallOptions nodes.
        const allNodes = sourceUnit.getChildrenBySelector(() => true);
        
        for (const node of allNodes) {
            if (node.type === 'FunctionCallOptions') {
                // Handle cases where FunctionCallOptions.expression is a MemberAccess
                // whose expression is tx.origin/msg.sender.
                const fcOpts = node as any;
                const expr = fcOpts.vExpression;
                
                if (expr && expr.type === 'MemberAccess') {
                    const outerMa = expr as MemberAccess;
                    // Check whether the method is call.
                    if (outerMa.memberName === 'call') {
                        const innerExpr = outerMa.vExpression;
                        if (innerExpr && innerExpr.type === 'MemberAccess') {
                            const innerMa = innerExpr as MemberAccess;
                            const globalName = this.isTargetGlobalAccess(innerMa);
                            if (globalName) {
                                if (!isAlreadyWrappedWithPayable(innerMa)) {
                                    targets.push({
                                        node: innerMa,
                                        reason: `${globalName}.call{value: ...}()`
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }

        return targets;
    }

    /**
     * Detect assignments to address payable values where the right-hand side is tx.origin/msg.sender.
     * This also handles IndexAccess (mapping[key], arr[i]) and MemberAccess (struct.field) on the left-hand side.
     * Example: owner = msg.sender; mapping[key] = msg.sender; struct.field = msg.sender;
     */
    private collectPayableAssignments(
        sourceUnit: SourceUnit
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const allNodes = sourceUnit.getChildrenBySelector(() => true);
        
        for (const node of allNodes) {
            if (node.type === 'Assignment') {
                const assignment = node as Assignment;
                
                // Check whether the left-hand side type is address payable.
                // This includes the typeString of IndexAccess (mapping/array) and MemberAccess (struct).
                const lhsTypeString = (assignment.vLeftHandSide as any)?.typeString || '';
                if (!lhsTypeString.includes('address payable')) {
                    continue;
                }

                // Recursively detect and wrap msg.sender/tx.origin on the right-hand side.
                this.collectTargetGlobalsInExpression(
                    assignment.vRightHandSide,
                    `assignment to address payable (lhs type: ${lhsTypeString})`,
                    targets
                );
            }
        }

        return targets;
    }

    /**
     * Detect tx.origin/msg.sender used in function-call arguments where an address payable is expected.
     * This is a robust approach that reads parameter types directly from FunctionDefinition via vReferencedDeclaration.
     * Example: foo(msg.sender) where the parameter type is address payable
     */
    private collectPayableFunctionArguments(
        sourceUnit: SourceUnit
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const functionCalls = sourceUnit.getChildrenByType(FunctionCall);
        
        for (const funcCall of functionCalls) {
            const args = funcCall.vArguments;
            if (!args || args.length === 0) {
                continue;
            }

            // Method 1: read FunctionDefinition parameter types directly from vReferencedDeclaration.
            const refDecl = (funcCall.vExpression as any)?.vReferencedDeclaration;
            if (refDecl && refDecl.type === 'FunctionDefinition') {
                const funcDef = refDecl as FunctionDefinition;
                const params = funcDef.vParameters?.vParameters || [];
                
                for (let i = 0; i < args.length && i < params.length; i++) {
                    const arg = args[i];
                    const paramTypeString = (params[i] as any).typeString || '';
                    
                    if (paramTypeString.includes('address payable')) {
                        this.collectTargetGlobalsInExpression(
                            arg,
                            `argument for address payable parameter (${funcDef.name || 'constructor'})`,
                            targets
                        );
                    }
                }
                continue;
            }

            // Method 2: extract parameter types from typeString (fallback).
            const funcTypeString = (funcCall.vExpression as any)?.typeString || '';
            const paramTypes = this.parseParameterTypes(funcTypeString);
            if (paramTypes.length === 0) {
                continue;
            }

            for (let i = 0; i < args.length && i < paramTypes.length; i++) {
                const arg = args[i];
                const paramType = paramTypes[i];

                if (paramType.includes('address payable')) {
                    this.collectTargetGlobalsInExpression(
                        arg,
                        `argument for address payable parameter (parsed from typeString)`,
                        targets
                    );
                }
            }
        }

        return targets;
    }

    /**
     * Detect tx.origin/msg.sender passed to address payable fields in struct-constructor arguments.
     * Example: BetFixture(msg.sender, stake, ...) where the player field is address payable
     */
    private collectPayableStructConstructorArgs(
        sourceUnit: SourceUnit
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const functionCalls = sourceUnit.getChildrenByType(FunctionCall);
        
        for (const funcCall of functionCalls) {
            const args = funcCall.vArguments;
            if (!args || args.length === 0) {
                continue;
            }

            // Check whether this is a struct constructor by looking for "struct XXX" in typeString.
            const callTypeString = (funcCall as any).typeString || '';
            if (!callTypeString.startsWith('struct ')) {
                continue;
            }

            // Read member types from StructDefinition via vReferencedDeclaration.
            const refDecl = (funcCall.vExpression as any)?.vReferencedDeclaration;
            if (refDecl && refDecl.type === 'StructDefinition') {
                const members = refDecl.vMembers || [];
                for (let i = 0; i < args.length && i < members.length; i++) {
                    const arg = args[i];
                    const memberTypeString = (members[i] as any).typeString || '';
                    
                    if (memberTypeString.includes('address payable')) {
                        this.collectTargetGlobalsInExpression(
                            arg,
                            `argument for address payable field in struct ${refDecl.name}`,
                            targets
                        );
                    }
                }
                continue;
            }

            // Fallback: infer struct member types from vExpression.typeString.
            // When typeString looks like "type(struct XXX ...)", inspect argument type strings directly.
            for (let i = 0; i < args.length; i++) {
                const arg = args[i];
                // The argument itself may be msg.sender/tx.origin while the expected struct field type is address payable.
                // That is hard to determine from typeString alone, so inspect vExpression type descriptions instead.
                if (arg.type === 'MemberAccess') {
                    const ma = arg as MemberAccess;
                    const globalName = this.isTargetGlobalAccess(ma);
                    if (globalName) {
                        // Whether the field at the corresponding position is address payable
                        // is already handled by the refDecl path above, so skip it here.
                    }
                }
            }
        }

        return targets;
    }

    /**
     * Detect .push(msg.sender) on arrays of type address payable[].
     * Example: payableAddresses.push(msg.sender)
     */
    private collectPayableArrayPush(
        sourceUnit: SourceUnit
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const functionCalls = sourceUnit.getChildrenByType(FunctionCall);
        
        for (const funcCall of functionCalls) {
            const args = funcCall.vArguments;
            if (!args || args.length !== 1) {
                continue;
            }

            // Check whether this is a .push() call.
            const expr = funcCall.vExpression;
            if (!expr || expr.type !== 'MemberAccess') {
                continue;
            }
            const ma = expr as MemberAccess;
            if (ma.memberName !== 'push') {
                continue;
            }

            // Check whether the base expression type is address payable[].
            const baseTypeString = (ma.vExpression as any)?.typeString || '';
            if (baseTypeString.includes('address payable[]') || 
                baseTypeString.includes('address payable [')) {
                this.collectTargetGlobalsInExpression(
                    args[0],
                    `push() into address payable[]`,
                    targets
                );
            }
        }

        return targets;
    }

    /**
     * Detect msg.sender/tx.origin inside a conditional expression.
     * Wrap them when the surrounding context expects address payable.
     * Example: address payable x = cond ? msg.sender : other;
     */
    private collectPayableConditionalExpr(
        sourceUnit: SourceUnit
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const allNodes = sourceUnit.getChildrenBySelector(() => true);
        
        for (const node of allNodes) {
            if (node.type !== 'Conditional') {
                continue;
            }

            const conditional = node as any;
            
            // Check whether the Conditional expression type itself is address payable.
            const condTypeString = conditional.typeString || '';
            let needsPayable = condTypeString.includes('address payable');
            
            // Also check whether the parent VariableDeclarationStatement or Assignment expects address payable.
            if (!needsPayable) {
                const parent = conditional.parent;
                if (parent) {
                    if (parent.type === 'VariableDeclarationStatement' || parent.type === 'VariableDeclaration') {
                        const parentTypeString = (parent as any).typeString || '';
                        needsPayable = parentTypeString.includes('address payable');
                    } else if (parent.type === 'Assignment') {
                        const lhsTypeString = ((parent as Assignment).vLeftHandSide as any)?.typeString || '';
                        needsPayable = lhsTypeString.includes('address payable');
                    }
                }
            }

            if (!needsPayable) {
                continue;
            }

            // Inspect trueExpression and falseExpression.
            const trueExpr = conditional.vTrueExpression;
            const falseExpr = conditional.vFalseExpression;
            
            if (trueExpr) {
                this.collectTargetGlobalsInExpression(trueExpr, 'conditional true branch', targets);
            }
            if (falseExpr) {
                this.collectTargetGlobalsInExpression(falseExpr, 'conditional false branch', targets);
            }
        }

        return targets;
    }

    /**
     * Detect msg.sender/tx.origin inside variable-declaration initializers, including recursive cases such as conditional expressions.
     * Example: address payable owner = msg.sender;
     *          address payable x = cond ? msg.sender : other;
     */
    private collectPayableVariableDeclarations(
        sourceUnit: SourceUnit
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const varDecls = sourceUnit.getChildrenByType(VariableDeclaration);
        
        for (const varDecl of varDecls) {
            const typeString = (varDecl as any).typeString || '';
            if (!typeString.includes('address payable')) {
                continue;
            }

            const initValue = varDecl.vValue;
            if (!initValue) {
                continue;
            }

            // Recursively detect msg.sender/tx.origin inside the initializer.
            this.collectTargetGlobalsInExpression(
                initValue,
                'initializer of address payable variable declaration',
                targets
            );
        }

        return targets;
    }

    /**
     * Detect tx.origin/msg.sender in return statements when the return type is address payable.
     * Example: return msg.sender; (return type is address payable)
     */
    private collectPayableReturns(
        sourceUnit: SourceUnit
    ): ConversionTarget[] {
        const targets: ConversionTarget[] = [];

        const allNodes = sourceUnit.getChildrenBySelector(() => true);
        
        for (const node of allNodes) {
            if (node.type === 'Return') {
                const returnStmt = node as any;
                const returnExpr = returnStmt.vExpression;
                
                if (!returnExpr) {
                    continue;
                }

                // Check whether returnExpr is MemberAccess for tx.origin or msg.sender.
                if (returnExpr.type === 'MemberAccess') {
                    const ma = returnExpr as MemberAccess;
                    const globalName = this.isTargetGlobalAccess(ma);
                    if (globalName) {
                        // Find the parent function definition and check the return type.
                        let parent = returnStmt.parent;
                        while (parent && parent.type !== 'FunctionDefinition') {
                            parent = parent.parent;
                        }

                        if (parent) {
                            const funcDef = parent as any;
                            const returnParams = funcDef.vReturnParameters?.vParameters || [];
                            const hasPayableReturn = returnParams.some(
                                (p: any) => (p.typeString || '').includes('address payable')
                            );

                            if (hasPayableReturn) {
                                if (!isAlreadyWrappedWithPayable(ma)) {
                                    targets.push({
                                        node: ma,
                                        reason: `address payable return value: ${globalName}`
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }

        return targets;
    }

    /**
     * Remove duplicates so the same node is not processed twice.
     */
    private deduplicateTargets(targets: ConversionTarget[]): ConversionTarget[] {
        const seen = new Set<number>();
        return targets.filter(t => {
            const id = t.node.id;
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
        });
    }

    /**
     * Generic helper that recursively searches an expression for msg.sender/tx.origin and adds them as targets.
     * It also traverses Conditional expressions and TupleExpression nodes.
     */
    private collectTargetGlobalsInExpression(
        expr: ASTNode | undefined,
        reason: string,
        targets: ConversionTarget[]
    ): void {
        if (!expr) return;

        // MemberAccess → check for msg.sender / tx.origin.
        if (expr.type === 'MemberAccess') {
            const ma = expr as MemberAccess;
            const globalName = this.isTargetGlobalAccess(ma);
            if (globalName) {
                if (!isAlreadyWrappedWithPayable(ma)) {
                    targets.push({
                        node: ma,
                        reason: `${reason} (${globalName})`
                    });
                }
            }
            return;
        }

        // Conditional → recurse into true/false branches.
        if (expr.type === 'Conditional') {
            const cond = expr as any;
            this.collectTargetGlobalsInExpression(cond.vTrueExpression, reason, targets);
            this.collectTargetGlobalsInExpression(cond.vFalseExpression, reason, targets);
            return;
        }

        // TupleExpression → recurse into each component.
        if (expr.type === 'TupleExpression') {
            const tuple = expr as any;
            const components = tuple.vOriginalComponents || tuple.vComponents || [];
            for (const comp of components) {
                this.collectTargetGlobalsInExpression(comp, reason, targets);
            }
            return;
        }
    }

    /**
     * Extract parameter types from a typeString of the form "function (type1,type2,...)".
     * The parser handles nested parentheses.
     */
    private parseParameterTypes(funcTypeString: string): string[] {
        const match = funcTypeString.match(/function\s*\(/);
        if (!match) return [];

        const startIdx = funcTypeString.indexOf('(', match.index || 0);
        if (startIdx === -1) return [];

        // Split parameters while handling nested parentheses.
        let depth = 0;
        let current = '';
        const params: string[] = [];
        
        for (let i = startIdx + 1; i < funcTypeString.length; i++) {
            const ch = funcTypeString[i];
            if (ch === '(') {
                depth++;
                current += ch;
            } else if (ch === ')') {
                if (depth === 0) break;
                depth--;
                current += ch;
            } else if (ch === ',' && depth === 0) {
                params.push(current.trim());
                current = '';
            } else {
                current += ch;
            }
        }
        if (current.trim()) {
            params.push(current.trim());
        }

        return params;
    }

    /**
     * Main process.
     */
    process(node: SourceUnit, context: ASTContext): void {
        this.context = context;
        this.convertedCount = 0;

        // Priority 1: detect msg.sender.transfer / msg.sender.send.
        const payableMethodTargets = this.collectPayableMethodCalls(node);
        
        // Priority 2: detect places where address payable is expected.
        const variableDeclTargets = this.collectPayableVariableDeclarations(node);
        const assignmentTargets = this.collectPayableAssignments(node);
        const functionArgTargets = this.collectPayableFunctionArguments(node);
        const structArgTargets = this.collectPayableStructConstructorArgs(node);
        const arrayPushTargets = this.collectPayableArrayPush(node);
        const returnTargets = this.collectPayableReturns(node);
        const callValueTargets = this.collectCallValueUsage(node);
        const conditionalTargets = this.collectPayableConditionalExpr(node);

        // Combine all targets and remove duplicates.
        const allTargets = this.deduplicateTargets([
            ...payableMethodTargets,
            ...variableDeclTargets,
            ...assignmentTargets,
            ...functionArgTargets,
            ...structArgTargets,
            ...arrayPushTargets,
            ...returnTargets,
            ...callValueTargets,
            ...conditionalTargets
        ]);

        if (allTargets.length === 0) {
            console.log('[TxOriginMsgSender] No tx.origin/msg.sender payable conversions needed');
            return;
        }

        console.log(`[TxOriginMsgSender] Found ${allTargets.length} conversion target(s)`);

        // Modify the AST node structure.
        for (const target of allTargets) {
            const success = wrapExpressionWithPayable(target.node as Expression, context);
            if (success) {
                this.convertedCount++;
                console.log(`  [APPLIED] ${target.reason}`);
            } else {
                console.warn(`  [FAILED] ${target.reason}`);
            }
        }

        console.log(`[TxOriginMsgSender] Wrapped ${this.convertedCount}/${allTargets.length} with payable() successfully`);
    }
}
