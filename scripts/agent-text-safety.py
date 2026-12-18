import ast
import re
import sys

GUARD = re.compile(r"setItem\s*\(\s*['\"]yh-sync-disabled['\"]\s*,\s*['\"]1['\"]\s*\)")


def unwrap(node):
    while isinstance(node, ast.Await):
        node = node.value
    return node


def is_call(node, method):
    node = unwrap(node)
    return isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == method


def receiver(node):
    node = unwrap(node)
    return node.func.value if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) else None


def name(node):
    return node.id if isinstance(node, ast.Name) else None


def guard_literal(node):
    node = unwrap(node)
    if not is_call(node, 'add_init_script') or not node.args:
        return False
    try:
        value = ast.literal_eval(node.args[0])
    except (ValueError, TypeError):
        return False
    return isinstance(value, str) and GUARD.search(value) is not None


def direct_functions(tree):
    found = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            found.append(node)
    return found


def has_guard_control_flow(statements):
    """Reject a disable guard whose execution is conditional or loop-dependent."""
    for statement in statements:
        for node in ast.walk(statement):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)) and node is not statement:
                continue
            if isinstance(node, ast.If):
                for branch in [node.test, *node.body, *node.orelse]:
                    if any(guard_literal(child) for child in ast.walk(branch)):
                        return True
            if isinstance(node, (ast.For, ast.AsyncFor, ast.While, ast.Match)):
                branches = ([*node.body, *node.orelse] if not isinstance(node, ast.Match)
                            else [child for case in node.cases for child in case.body])
                if any(guard_literal(child) for branch in branches for child in ast.walk(branch)):
                    return True
            if isinstance(node, ast.Try):
                branches = [*node.orelse, *node.finalbody]
                branches.extend(child for handler in node.handlers for child in handler.body)
                if any(guard_literal(child) for branch in branches for child in ast.walk(branch)):
                    return True
    return False


def statements_for(scope):
    """Flatten unconditional with-blocks; retain branch statements as barriers."""
    result = []
    for statement in scope:
        if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        if isinstance(statement, (ast.With, ast.AsyncWith)):
            result.extend(statements_for(statement.body))
        elif isinstance(statement, ast.Try):
            cleanup_calls = {'new_context', 'new_page', 'add_init_script', 'goto', 'set_content'}
            cleanup_has_relevant = any(
                isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in cleanup_calls
                for child in statement.finalbody for node in ast.walk(child)
            )
            if not statement.handlers and not statement.orelse and not cleanup_has_relevant:
                result.extend(statements_for(statement.body))
            else:
                result.append(statement)
        elif isinstance(statement, ast.If):
            result.append(statement)
        elif isinstance(statement, (ast.For, ast.AsyncFor, ast.While, ast.Match)):
            result.append(statement)
        else:
            result.append(statement)
    return result


def analyze_scope(scope, factories=None, parameters=()):
    factories = factories or {}
    if has_guard_control_flow(scope):
        return False, None, False

    contexts = {}
    pages = {}
    returned_contract = None
    safe = True
    unverified = False

    def context_for(owner):
        owner = unwrap(owner) if isinstance(owner, ast.Await) else owner
        direct = name(owner)
        if direct in contexts:
            return direct
        if isinstance(owner, ast.Attribute) and owner.attr == 'context':
            return pages.get(name(owner.value))
        return None

    def check_call(node, assigned=False):
        nonlocal safe
        call = unwrap(node)
        if not isinstance(call, ast.Call):
            return
        method = call.func.attr if isinstance(call.func, ast.Attribute) else None
        if isinstance(call.func, ast.Name) and call.func.id in {'new_page', 'new_context'}:
            safe = False
        if method == 'new_context':
            if not assigned:
                safe = False
        elif method == 'add_init_script':
            owner = name(receiver(call))
            if guard_literal(call):
                if owner not in contexts:
                    safe = False
                else:
                    contexts[owner] = True
        elif method == 'new_page':
            context = context_for(receiver(call))
            if context is None or context not in contexts:
                owner = receiver(call)
                if isinstance(owner, ast.Attribute) and owner.attr == 'context' and name(owner.value) in parameters:
                    unverified = True
                else:
                    safe = False
            elif assigned:
                # The assignment handler records the resulting page mapping.
                pass
        elif method in {'goto', 'set_content'}:
            page = name(receiver(call))
            context = pages.get(page)
            if context == 'unverified' or (context is None and page in parameters):
                unverified = True
            elif context is None or not contexts.get(context, False):
                safe = False

    for statement in statements_for(scope):
        if isinstance(statement, ast.If):
            # Any security-relevant effect in a branch is not considered proven.
            branch_calls = [node for node in ast.walk(statement) if isinstance(node, ast.Call)]
            if any(is_call(node, 'new_context') or is_call(node, 'new_page') for node in branch_calls):
                safe = False
            elif any(is_call(node, 'add_init_script') for node in branch_calls):
                unverified = True
            continue
        if isinstance(statement, (ast.For, ast.AsyncFor, ast.While, ast.Try, ast.Match)):
            branch_calls = [node for node in ast.walk(statement) if isinstance(node, ast.Call)]
            if any(is_call(node, 'new_context') or is_call(node, 'new_page') or is_call(node, 'add_init_script')
                   for node in branch_calls):
                unverified = True
            continue

        if isinstance(statement, (ast.Assign, ast.AnnAssign)):
            value = unwrap(statement.value)
            targets = statement.targets if isinstance(statement, ast.Assign) else [statement.target]
            target_names = [name(target) for target in targets]
            target_names = [target for target in target_names if target]
            if is_call(value, 'new_context'):
                for target in target_names:
                    contexts[target] = False
                check_call(value, assigned=True)
                continue
            helper = value.func.id if isinstance(value, ast.Call) and isinstance(value.func, ast.Name) else None
            if helper in factories:
                contract = factories[helper]
                targets = targets[0].elts if len(targets) == 1 and isinstance(targets[0], (ast.Tuple, ast.List)) else targets
                source_contexts = {}
                for target, (kind, source) in zip(targets, contract):
                    target_name = name(target)
                    if not target_name:
                        safe = False
                        continue
                    if kind == 'context':
                        contexts[target_name] = True
                        source_contexts[source] = target_name
                    elif kind == 'page':
                        context_name = source_contexts.get(source)
                        if context_name is None:
                            safe = False
                        pages[target_name] = context_name
                continue
            if is_call(value, 'new_page'):
                context = context_for(receiver(value))
                if context is None or context not in contexts:
                    owner = receiver(value)
                    if isinstance(owner, ast.Attribute) and owner.attr == 'context' and name(owner.value) in parameters:
                        unverified = True
                        context = 'unverified'
                    else:
                        safe = False
                for target in target_names:
                    pages[target] = context
                check_call(value, assigned=True)
                continue
            source = name(value)
            if source in contexts:
                for target in target_names:
                    contexts[target] = contexts[source]
                continue

        if isinstance(statement, ast.Return):
            values = statement.value.elts if isinstance(statement.value, (ast.Tuple, ast.List)) else [statement.value]
            contract = []
            includes_browser_object = False
            for value in values:
                variable = name(value)
                if variable in contexts:
                    includes_browser_object = True
                    if not contexts[variable]:
                        safe = False
                    contract.append(('context', variable))
                elif variable in pages:
                    includes_browser_object = True
                    context_name = pages[variable]
                    if context_name is None or not contexts.get(context_name, False):
                        safe = False
                    contract.append(('page', context_name))
                elif any(name(item) in contexts or name(item) in pages for item in ast.walk(value)):
                    includes_browser_object = True
                    safe = False
            if includes_browser_object and (safe or unverified):
                returned_contract = contract
            continue

        # Walk expressions in source order; all unknown/bare page constructors fail closed.
        for node in ast.walk(statement):
            if isinstance(node, ast.Call):
                if isinstance(node.func, ast.Name) and node.func.id in {'new_page', 'new_context'}:
                    safe = False
                    continue
                method = node.func.attr if isinstance(node.func, ast.Attribute) else None
                if method == 'new_context':
                    # Assignment calls were consumed above.
                    safe = False
                elif method == 'new_page':
                    context = context_for(receiver(node))
                    if context is None or context not in contexts:
                        safe = False
                elif method == 'add_init_script':
                    check_call(node)
                elif method in {'goto', 'set_content'}:
                    check_call(node)

    if any(not initialized for initialized in contexts.values()):
        safe = False
    return safe, returned_contract if safe else None, unverified


def analyze(source):
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return False

    functions = direct_functions(tree)
    top_level_functions = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))]
    factories = {}
    for function in top_level_functions:
        factory_safe, contract, _ = analyze_scope(function.body)
        if factory_safe and contract:
            factories[function.name] = contract
    module_safe, _, module_unverified = analyze_scope(tree.body, factories)
    unverified = module_unverified
    # Every function scope containing a browser context/page operation must independently be safe.
    for function in functions:
        body_nodes = list(ast.walk(function))
        relevant = any(is_call(node, method) for node in body_nodes
                       for method in ('new_context', 'new_page', 'add_init_script', 'goto', 'set_content'))
        if relevant:
            parameters = [arg.arg for arg in [*function.args.posonlyargs, *function.args.args, *function.args.kwonlyargs]]
            safe, _, scope_unverified = analyze_scope(function.body, factories, parameters)
            if not safe:
                return False
            unverified = unverified or scope_unverified
    if not module_safe:
        return False
    return 'unverified' if unverified else True


if __name__ == '__main__':
    result = analyze(sys.stdin.read())
    print(result if isinstance(result, str) else ('true' if result else 'false'))
