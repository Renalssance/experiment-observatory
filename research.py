"""Question membership and researcher-authored notes in research-route.json."""
from store import strict_json


TEXT_FIELDS = ('title', 'status', 'baseline', 'conclusion', 'next_plan')


def read_route(roots):
    """Read the project's route without creating or normalising files on disk."""
    for root in roots:
        path = root/'research-route.json'
        if path.is_symlink():
            return {}
        try:
            route = strict_json(path.read_text(encoding='utf-8-sig'))
        except FileNotFoundError:
            continue
        except (OSError, ValueError):
            return {}
        if isinstance(route, dict) and isinstance(route.get('questions', []), list):
            return route
        return {}
    return {}


def declared(study, key):
    return isinstance(study.get('question_ids'), list) and key in study['question_ids']


def questions_for(route, studies):
    result = []
    for question in route.get('questions', []):
        if not isinstance(question, dict) or not isinstance(question.get('id'), str) or not question['id']:
            continue
        key = question['id']
        assigned = question.get('studies', [])
        excluded = question.get('exclude_studies', [])
        members = [name for name, study in studies.items()
                   if (isinstance(assigned, list) and name in assigned)
                   or (declared(study, key) and not (isinstance(excluded, list) and name in excluded))]
        item = {k: question[k] for k in TEXT_FIELDS if isinstance(question.get(k), str)}
        item.update(id=key, title=item.get('title') or key, studies=members)
        metrics = question.get('metrics')
        if isinstance(metrics, list):
            item['metrics'] = [m for m in metrics if isinstance(m, str) and m]
        evidence = question.get('evidence')
        if isinstance(evidence, list):
            item['evidence'] = [dict(study=e['study'], file=e.get('file', ''),
                                     **{field:e[field] for field in ('anchor','label') if isinstance(e.get(field), str)})
                                for e in evidence
                                if isinstance(e, dict) and e.get('study') in members and isinstance(e.get('file', ''), str)]
        result.append(item)
    return result
