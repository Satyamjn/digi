import { PutBucketCorsCommand, S3Client } from "@aws-sdk/client-s3";
import { S3_CREDENTIAL } from "../constants/constant.js";

export const s3 = new S3Client({
  region: S3_CREDENTIAL.S3_REGION as string,
  endpoint: S3_CREDENTIAL.S3_ENDPOINT as string,
  credentials: {
    accessKeyId: S3_CREDENTIAL.S3_ACCESS_KEY as string,
    secretAccessKey: S3_CREDENTIAL.S3_SECRET_KEY as string,
  },
  // new
  // forcePathStyle: true,
  //   useAccelerateEndpoint: process.env.S3_ACCELERATION_ENABLED === "true",
  //   requestHandler: {
  //   connectionTimeout: 3000,
  //   socketTimeout:     120000,
  // },
  //new end
  
});


// new
// export const s3Accelerated = new S3Client({
//   region:      S3_CREDENTIAL.S3_REGION,
//   credentials: {
//     accessKeyId:     S3_CREDENTIAL.S3_ACCESS_KEY,
//     secretAccessKey: S3_CREDENTIAL.S3_SECRET_KEY,
//   },
//   useAccelerateEndpoint: true, 
// });
// new end

export const setBucketCors = async () => {
  try {
    const command = new PutBucketCorsCommand({
      Bucket: "digiiplex-dev",
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedHeaders: ["*"],
            AllowedMethods: ["GET", "PUT"],
            AllowedOrigins: [
              "http://localhost:5173",
              "http://digiiplex.local",
              "http://admin.digiiplex.local",
              "http://superadmin.digiiplex.local",
              "http://creator.digiiplex.local",
              "http://digiiplex.com",
              "http://admin.digiiplex.com",
              "http://superadmin.digiiplex.com",
              "http://creator.digiiplex.com"
            ],
            ExposeHeaders: ["ETag"],
            MaxAgeSeconds: 3000,
          },
        ],
      },
    });

    await s3.send(command);

    console.log("CORS applied successfully");
  } catch (error) {
    console.error("CORS error", error);
  }
};