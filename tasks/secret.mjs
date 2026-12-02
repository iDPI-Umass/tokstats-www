import { Ensemble, parseSecretName } from "ensemble";
import prompts from "prompts";
import * as h from "./helpers.mjs";

const secretsManager = new Ensemble.SecretsManager();

const generate = async function ({ type, name, bundle }) {
  let result;

  switch ( type ) {
    case "environment":
      result = process.env[ name ];
      if ( result == null ) {
        throw new Error( `Secret [ ${ name } ] environment variable not set` );
      }
      return result;
    case "prompt":
      result = await prompts({
        type: "password",
        name: "value",
        message: `Enter secret [ ${ name } ]:`
      });
      return result.value;
    case "bundle":
      result = {};
      for ( const config of bundle ) {
        result[ config.name ] = await generate( config );
      }
      return JSON.stringify( result );
    default:
      throw new Error( "unknown secret type" );
  }
};

// Verify that all secrets in config exist.
const check = async function ( config ) {
  const configuredSecrets = config.secrets ?? [];
  const missing = [];
  for ( const secret of configuredSecrets ) {
    const exists = await secretsManager.hasSecret( secret.name );
    if ( !exists ) {
      missing.push( secret.name );
    }
  }

  if ( missing.length > 0 ) {
    for ( const name of missing ) {
      console.warn( `Secret [ ${ name } ] does not exist` );
    }
    throw new Error( "secrets: check failed" );
  }
};

const findEntry = function ( rawName, configuredSecrets ) {
  const [ name, subName ] = parseSecretName( rawName );

  if ( subName != null ) {
    const entry = configuredSecrets.find( secret => secret.name === name );
    return entry?.bundle?.find( secret => secret.name === subName );
  } else {
    return configuredSecrets.find( secret => secret.name === name );
  }
};

// Update a specific secret, creating if it doesn't yet exist.
const put = async function ( config ) {
  const name = h.getFlag( "name", config );
  const configuredSecrets = config.secrets ?? [];
  const entry = findEntry( name, configuredSecrets );

  if ( entry == null ) {
    throw new Error( `secrets: put secret failed, [ ${ name } ] is not configured.` );
  } else {
    const secret = await generate( entry );
    await secretsManager.setSecret( name, secret );
  }
};

// Cycle through all secrets and update only if they do not yet exist.
const putAll = async function ( config ) {
  const configuredSecrets = config.secrets ?? [];
  const missing = [];
  for ( const entry of configuredSecrets ) {
    const exists = await secretsManager.hasSecret( entry.name );
    if ( exists === false ) {
      missing.push( entry );
    }
  }

  for ( const entry of missing ) {
    try {
      const secret = await generate( entry );
      await secretsManager.setSecret( entry.name, secret );
      console.log( `updated secret [ ${ entry.name } ]` );
    } catch ( error ) {
      console.error( error.message );
    }
  }
};

// Fetch and display a given secret from secrets' storage.
const get = async function ( config ) {
  const name = h.getFlag( "name", config );
  console.log( `\n${ await secretsManager.getSecret( name ) }\n` );
};

// Remove a given secret from secrets' storage.
const remove = async function ( config ) {
  const name = h.getFlag( "name", config );
  await secretsManager.deleteSecret( name );
  console.log( `secret: deleted secret [ ${ name } ]` );
};

export {
  check,
  put,
  putAll,
  get,
  remove
};
