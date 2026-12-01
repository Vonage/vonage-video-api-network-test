import dotenv from 'dotenv';
dotenv.config();
import OpenTok from 'opentok';
import * as fs from 'fs';
import { dirname } from 'path';

const apiKey = process.env.TEST_API_KEY;
const apiSecret = process.env.TEST_API_SECRET;

if (!apiKey) {
  console.error('Environment variable TEST_API_KEY is not set. Please set it before running this script.');
  process.exit(1);
}

if (!apiSecret) {
  console.error('Environment variable TEST_API_SECRET is not set. Please set it before running this script.');
  process.exit(1);
}

function createSessionAndToken({apiKey, apiSecret}) {
  return new Promise((resolve, reject) => {
    const opentok = new OpenTok(apiKey, apiSecret);
    opentok.createSession({ mediaMode: 'routed' }, (error, session) => {
      if (error) {
        reject(error);
      } else {
        const token = opentok.generateToken(session.sessionId);
        const { sessionId } = session;
        resolve({ apiKey, sessionId, token });
      }
    });
  });
}

function writeCredentials(credentialsArray) {
  const [primary, faultyLogging, faultyApi] = credentialsArray;
  const credentials = { primary, faultyLogging, faultyApi };
  const filePath = './test/credentials.json';
  return fs.promises.mkdir(dirname(filePath), { recursive: true })
    .then(() => fs.promises.writeFile(filePath, JSON.stringify(credentials, null, 2)));
}

function generateCredentials(){
  const create = () => createSessionAndToken({ apiKey, apiSecret });

  Promise.all([create(), create(), create()])
    .then(writeCredentials)
    .then(() => console.info('Generated session credentials for test.'))
    .catch(e => {
      console.error('Failed to generate test credentials', e);
      process.exitCode = 1;
    });
}

generateCredentials();
