class FirestoreError extends Error {
    constructor(code) {
        super('Firestore request failed');
        this.code = code;
    }
}

function encode(value) {
    if (value === null) return {nullValue: null};
    if (value instanceof Date) return {timestampValue: value.toISOString()};
    if (Array.isArray(value)) return {arrayValue: {values: value.map(encode)}};
    if (typeof value === 'object') return {mapValue: {fields: encodeFields(value)}};
    if (typeof value === 'string') return {stringValue: value};
    if (typeof value === 'boolean') return {booleanValue: value};
    return Number.isInteger(value) ? {integerValue: String(value)} : {doubleValue: value};
}

function encodeFields(data) {
    return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, encode(value)]));
}

function decode(value) {
    if ('integerValue' in value) return Number(value.integerValue);
    if ('timestampValue' in value) return new Date(value.timestampValue);
    if (value.arrayValue) return (value.arrayValue.values ?? []).map(decode);
    if (value.mapValue) return decodeFields(value.mapValue.fields);
    return Object.values(value)[0];
}

function decodeFields(fields = {}) {
    return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]));
}

export function createStore(projectId, token, api = 'https://firestore.googleapis.com/v1') {
    const root = 'projects/' + projectId + '/databases/(default)/documents';
    const pathOf = ({name}) => name.slice(root.length + 1);
    async function post(path, body) {
        const response = await fetch(api + '/' + root + path, {
            method: 'POST',
            headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(12000)
        });
        const data = await response.json();
        if (!response.ok) throw new FirestoreError(data.error?.status);
        return data;
    }

    async function getMany(paths, transaction) {
        if (!paths.length) return new Map();
        const result = await post(':batchGet', {
            documents: [...new Set(paths)].map((path) => root + '/' + path),
            transaction
        });
        return new Map(result.filter(({found}) => found).map(({found}) => [pathOf(found), decodeFields(found.fields)]));
    }

    const set = (path, data) => ({update: {name: root + '/' + path, fields: encodeFields(data)}});
    const remove = (path) => ({delete: root + '/' + path});
    const commit = (writes, transaction) => post(':commit', {writes, transaction});
    const get = async (path, transaction) => (await getMany([path], transaction)).get(path);

    async function runQuery(collectionId, parent, field, filter, descending, limit, transaction) {
        const result = await post((parent ? '/' + parent : '') + ':runQuery', {
            transaction,
            structuredQuery: {
                from: [{collectionId}],
                where: filter,
                orderBy:
                    descending == null
                        ? undefined
                        : [{field: {fieldPath: field}, direction: descending ? 'DESCENDING' : 'ASCENDING'}],
                limit
            }
        });
        return result
            .filter(({document}) => document)
            .map(({document}) => ({
                path: pathOf(document),
                ...decodeFields(document.fields)
            }));
    }

    const fieldFilter = (field, op, value) => ({fieldFilter: {field: {fieldPath: field}, op, value: encode(value)}});
    const query = (collectionId, parent, field, filter, descending, limit) =>
        runQuery(collectionId, parent, field, filter && fieldFilter(field, filter.op, filter.value), descending, limit);

    async function transact(work) {
        for (let attempt = 0; ; attempt++) {
            const {transaction} = await post(':beginTransaction', {});
            const writes = [];
            try {
                const result = await work({
                    get: (path) => get(path, transaction),
                    getMany: (paths) => getMany(paths, transaction),
                    findEqual: (collectionId, values) =>
                        runQuery(
                            collectionId,
                            '',
                            undefined,
                            {
                                compositeFilter: {
                                    op: 'AND',
                                    filters: Object.entries(values).map(([field, value]) =>
                                        fieldFilter(field, 'EQUAL', value)
                                    )
                                }
                            },
                            undefined,
                            undefined,
                            transaction
                        ),
                    set: (path, data) => writes.push(set(path, data)),
                    remove: (path) => writes.push(remove(path))
                });
                if (writes.length) await commit(writes, transaction);
                else await post(':rollback', {transaction});
                return result;
            } catch (error) {
                await post(':rollback', {transaction}).catch(() => {});
                if (!['ABORTED', 'FAILED_PRECONDITION'].includes(error.code) || attempt >= 3) throw error;
            }
        }
    }
    return {get, getMany, query, transact, remove, commit};
}
