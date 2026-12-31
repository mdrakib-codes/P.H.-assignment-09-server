import { COLLECTION_NAMES } from './collections.js';
import { INDEX_DEFINITIONS } from './indexes.js';

const USER_EMAIL_INDEX_NAME = 'user_email_uidx';
const USER_EMAIL_MIGRATION_INDEX_NAME = 'user_email_uidx_ci_migration';
const INDEX_CONFLICT_CODES = new Set([85, 86]);
const INDEX_NOT_FOUND_CODES = new Set([27]);

const isNamespaceExists = (error) =>
  error?.code === 48 || error?.codeName === 'NamespaceExists';

const isIndexConflict = (error) =>
  INDEX_CONFLICT_CODES.has(error?.code) ||
  ['IndexOptionsConflict', 'IndexKeySpecsConflict'].includes(error?.codeName);

const isIndexNotFound = (error) =>
  INDEX_NOT_FOUND_CODES.has(error?.code) || error?.codeName === 'IndexNotFound';

const normalizeCollation = (collation) => {
  if (!collation) {
    return null;
  }

  return {
    locale: collation.locale,
    caseLevel: collation.caseLevel ?? false,
    caseFirst: collation.caseFirst ?? 'off',
    strength: collation.strength ?? 3,
    numericOrdering: collation.numericOrdering ?? false,
    alternate: collation.alternate ?? 'non-ignorable',
    maxVariable: collation.maxVariable ?? 'punct',
    normalization: collation.normalization ?? false,
    backwards: collation.backwards ?? false
  };
};

const indexOptions = (definition) =>
  JSON.stringify({
    unique: definition.unique ?? false,
    sparse: definition.sparse ?? false,
    partialFilterExpression: definition.partialFilterExpression ?? null,
    collation: normalizeCollation(definition.collation)
  });

const isEquivalentIndex = (index, definition) =>
  JSON.stringify(index.key) === JSON.stringify(definition.key) &&
  indexOptions(index) === indexOptions(definition);

const findEquivalentIndexName = async (collection, definition) => {
  if (typeof collection.listIndexes !== 'function') {
    return null;
  }

  const existingIndexes = await collection.listIndexes().toArray();
  return existingIndexes.find((index) => isEquivalentIndex(index, definition))?.name ?? null;
};

const findConflictingIndexNames = async (collection, definition) => {
  if (typeof collection.listIndexes !== 'function') {
    return [definition.name];
  }

  const existingIndexes = await collection.listIndexes().toArray();
  const key = JSON.stringify(definition.key);

  return existingIndexes
    .filter(
      (index) =>
        index.name === definition.name ||
        (JSON.stringify(index.key) === key &&
          indexOptions(index) !== indexOptions(definition))
    )
    .map((index) => index.name);
};

const dropIndexIfPresent = async (collection, name) => {
  try {
    await collection.dropIndex(name);
  } catch (error) {
    if (!isIndexNotFound(error)) {
      throw error;
    }
  }
};

const ensureEquivalentIndex = async (collection, definition) => {
  const existingName = await findEquivalentIndexName(collection, definition);
  if (existingName) {
    return existingName;
  }

  try {
    await collection.createIndexes([definition]);
    return definition.name;
  } catch (error) {
    if (!isIndexConflict(error)) {
      throw error;
    }

    const equivalentName = await findEquivalentIndexName(collection, definition);
    if (equivalentName) {
      return equivalentName;
    }

    throw error;
  }
};

const createCollectionIndexes = async (collection, definitions) => {
  try {
    await collection.createIndexes(definitions);
    return definitions.map((definition) => definition.name);
  } catch (error) {
    if (!isIndexConflict(error)) {
      throw error;
    }
  }

  const created = [];

  for (const definition of definitions) {
    try {
      await collection.createIndexes([definition]);
      created.push(definition.name);
      continue;
    } catch (error) {
      if (!isIndexConflict(error) || definition.name !== USER_EMAIL_INDEX_NAME) {
        throw error;
      }
    }

    const migrationDefinition = {
      ...definition,
      name: USER_EMAIL_MIGRATION_INDEX_NAME
    };
    const stagingIndexName = await ensureEquivalentIndex(collection, migrationDefinition);

    const conflictingNames = (await findConflictingIndexNames(collection, definition)).filter(
      (name) => name !== stagingIndexName
    );

    for (const name of conflictingNames) {
      await dropIndexIfPresent(collection, name);
    }

    if (stagingIndexName !== definition.name) {
      await dropIndexIfPresent(collection, stagingIndexName);
    }

    await collection.createIndexes([definition]);
    created.push(definition.name);
  }

  return created;
};

export const initializeCollectionsAndIndexes = async (db) => {
  const created = [];

  for (const name of Object.values(COLLECTION_NAMES)) {
    try {
      await db.createCollection(name);
      created.push(name);
    } catch (error) {
      if (!isNamespaceExists(error)) {
        throw error;
      }
    }
  }

  const indexes = {};

  for (const [collectionKey, definitions] of Object.entries(INDEX_DEFINITIONS)) {
    const collectionName = COLLECTION_NAMES[collectionKey];
    indexes[collectionName] = await createCollectionIndexes(
      db.collection(collectionName),
      definitions
    );
  }

  return { created, indexes };
};
