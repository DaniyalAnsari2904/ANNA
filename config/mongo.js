import mongoose from 'mongoose';

let isConnected = false;

export const connectMongo = async () => {
  if (isConnected) return;

  const uri = process.env.PROD_MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI not defined in environment');
  // console.log(`This is mongo url ${process.env.PROD_MONGODB_URI}`);
  

  await mongoose.connect(uri, {
    dbName: process.env.MONGODB_DB_NAME || 'anna',
  });

  isConnected = true;
  console.log('[MongoDB] Connected');

  mongoose.connection.on('disconnected', () => {
    isConnected = false;
    console.warn('[MongoDB] Disconnected — will reconnect on next request');
  });
};