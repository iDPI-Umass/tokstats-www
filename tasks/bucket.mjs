import { Ensemble } from "ensemble";
import { setTimeout as sleep } from "node:timers/promises";
import { log } from "./helpers.mjs";

const SYNC_CACHE_CONTROL = "max-age=60, s-maxage=31536000";
const s3 = new Ensemble.S3();

const checkBucket = async function ( bucket ) {
  const exists = await s3.hasBucket( bucket.name );

  if ( exists !== true ) {
    throw new Error( `Bucket ${ bucket.name } is not configured.` );
  }
};

const check = async function ( config ) {
  for ( const bucket of config.buckets ) {
    await checkBucket( bucket );
  }
};

const deployBucket = async function ( bucket ) {
  if ( !( await s3.hasBucket( bucket.name ) ) ) {
    await s3.putBucket( bucket.name );
    log( `initialized ${ bucket.name }` );
    log( "waiting for bucket to stabilize..." );
    await sleep( 30_000 );
  }

  // Place the bucket into website mode.
  log( `configuring ${ bucket.name } for website mode` );
  await s3.deletePublicAccessBlock( bucket.name );
  await s3.putBucketPolicy( bucket.name, {
    Version: "2012-10-17",
    Statement: [{
      Sid: "Web Site Access",
      Effect: "Allow",
      Principal: "*",
      Action: "s3:GetObject",
      Resource: `${ s3.getBucketARN( bucket.name ) }/*`
    }]
  });

  if ( bucket.website != null ) {
    await s3.putBucketWebsite( bucket.name, bucket.website );
  } else if ( bucket.redirect != null ) {
    await s3.putBucketRedirect( bucket.name, bucket.redirect );
  }
  log( `${ bucket.name } deployed!` );
};

const deploy = async function ( config ) {
  for ( const bucket of config.buckets ) {
    await deployBucket( bucket );
  }
};

const teardownBucket = async function ( bucket ) {
  log( `emptying bucket ${ bucket.name } ` );
  await s3.emptyBucket( bucket.name );
  log( `bucket ${ bucket.name } now empty, deleting...` );
  await s3.deleteBucket( bucket.name );
  log( `bucket ${ bucket.name } deleted.` );
};

const teardown = async function ( config ) {
  for ( const bucket of config.buckets ) {
    await teardownBucket( bucket );
  }
};

const uploadSyncedFile = async function ( bucket, operation ) {
  await s3.putObject({
    bucket,
    key: operation.key,
    contentMD5: operation.file.hash64,
    contentType: operation.file.type,
    cacheControl: SYNC_CACHE_CONTROL,
    body: operation.file.content
  });
};

// Performs an optimized sync with the site's S3 bucket. This will target differences
// in the S3 bucket relative to the local directory. Local directory is authoritative.
const sync = async function ( config, files ) {
  const bucket = config[ "bucket-sync" ]?.bucket ?? config.buckets[ 0 ].name;
  const operations = [];

  // First, get a dictionary of published items.
  const published = {};
  const objects = await s3.listObjects( bucket );
  for ( const object of objects ) {
    published[ object.Key ] = Object.assign( object, {
      ETag: JSON.parse( object.ETag )
    });
  }

  // Next, iterate through the filesystem looking for differences.
  for ( const file of files ) {
    const key = file.path;
    const remote = published[ key ];
    if ( remote == null ) {
      operations.push({ type: "add", key, file });
      delete published[ key ];
    } else if ( file.hash16 !== remote.ETag ) {
      operations.push({ type: "update", key, file });
      delete published[ key ];
    } else {
      delete published[ key ];
    }
  }

  // Anything left in published has no local counterpart, so delete it.
  for ( const key in published ) {
    operations.push({ type: "delete", key });
  }

  if ( operations.length > 0 ) {
    for ( const operation of operations ) {
      if ( operation.type === "add" || operation.type === "update" ) {
        log( `... ${ operation.type } [ ${ operation.key } ]` );
        await uploadSyncedFile( bucket, operation );
      } else if ( operation.type === "delete" ) {
        log( `... delete [ ${ operation.key } ]` );
        await s3.deleteObject( bucket, operation.key );
      }
    }
  } else {
    log( "No file sync required." );
  }
};

export {
  check,
  deploy,
  teardown,
  sync
};
