import app from '../src/app.js';
import { connectDatabase } from '../src/config/database.js';

let databaseConnection;

const ensureDatabaseConnection = async () => {
  if (!databaseConnection) {
    databaseConnection = connectDatabase().catch(() => {
      databaseConnection = undefined;
    });
  }

  await databaseConnection;
};

export default async (request, response) => {
  await ensureDatabaseConnection();
  return app(request, response);
};
