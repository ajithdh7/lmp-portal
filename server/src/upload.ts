import multer from 'multer';
import { config } from './config.js';

/** In-memory multipart parser; files are then written by storage.saveFile or parsed directly. */
export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024 } });
