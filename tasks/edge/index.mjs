import FS from "node:fs/promises";
import Path from "node:path";
import { Ensemble } from "ensemble";
import Handlebars from "handlebars";
import * as Text from "@dashkite/joy/text";
import * as Type from "@dashkite/joy/type";
import { log } from "../helpers.mjs";

const cloudformation = new Ensemble.CloudFormation();
const cloudfront = new Ensemble.CloudFront();
const route53 = new Ensemble.Route53();

const getStackName = function ( config ) {
  const namespace = config.namespace;
  const name = config.edge.name;
  const environment = config.environment;

  return `${ namespace }-${ environment }-${ name }`;
};

const getDescription = function ({ namespace, environment, edge }) {
  if ( edge.description != null ) {
    return edge.description;
  } else {
    return Text.titleCase( `${ namespace } ${ edge.name } ${ environment }` );
  }
};

const getTLD = function ( string ) {
  return string
    .split( "." )
    .slice( -2 )
    .join( "." );
};

const awsCase = function ( string ) {
  string = Text.normalize( string );
  string = Text.titleCase( string );
  string = Text.camelCase( string );
  string = Text.capitalize( string );
  return string;
};

const getAliases = function ( aliases ) {
  const results = [];
  for ( const alias of aliases ) {
    if ( Type.isString( alias ) ) {
      results.push({ domain: alias });
    } else {
      results.push( alias );
    }
  }
  return results;
};

const getOrigins = function ( origins ) {
  const results = [];
  for ( const origin of origins ) {
    const _origin = {
      domain: origin.domain,
      custom: {}
    };

    _origin.custom.httpPort = origin.httpPort || origin.port || 80;
    _origin.custom.httpsPort = origin.httpsPort || origin.port || 443;

    if ( origin.protocol === "http" ) {
      _origin.custom.https = false;
    } else {
      _origin.custom.https = true;
    }

    results.push( _origin );
  }

  return results;
};

const getCertificateAliases = function ( aliases ) {
  const result = {};
  for ( const alias of aliases ) {
    const tld = getTLD( alias.domain );
    if ( result[ tld ] == null ) {
      result[ tld ] = `*.${ tld }`;
    }
  }
  return Object.values( result );
};

const getDNSEntries = async function ( aliases ) {
  const result = {};
  for ( const alias of aliases ) {
    const tld = getTLD( alias.domain );
    if ( result[ tld ] == null ) {
      result[ tld ] = {
        tld: tld,
        zone: await route53.resolveHostedZoneId({ domain: tld }),
        aliases: []
      };
    }
    result[ tld ].aliases.push( alias.domain );
  }
  return Object.values( result );
};

const getCache = function ( edge ) {
  const ttl = edge.ttl || {};
  const headers = edge.headers || [ "Authorization", "Host" ];

  const options = {
    ttl: {
      default: 0,
      min: 0,
      max: 31536000 // One year
    },
    compress: true,
    headers: headers,
    queries: "all"
  };

  if ( ttl.default != null ) {
    options.ttl.default = ttl.default;
  }

  if ( ttl.min != null ) {
    options.ttl.min = ttl.min;
  }

  if ( ttl.max != null ) {
    options.ttl.max = ttl.max;
  }

  return options;
};

const renderCloudFrontTemplate = async function ( options ) {
  const handlebars = Handlebars.create();
  handlebars.registerHelper({ awsCase });
  const templatePath = Path.resolve( "tasks", "edge", "templates", "cloudfront.yaml.hbs" );
  const source = await FS.readFile( templatePath, "utf8" );
  const template = handlebars.compile( source );
  return template( options );
};

const deploy = async function ( config ) {
  const edge = config.edge;
  const name = edge.name == null ? "edge" : edge.name;
  const namespace = config.namespace;
  const environment = config.environment;
  const aliases = getAliases( edge.aliases );
  const origins = getOrigins( edge.origins );

  const options = {
    name,
    namespace,
    environment,
    aliases,
    dns: await getDNSEntries( aliases ),
    cache: getCache( edge ),
    certificate: {
      verification: edge.certificate.verification,
      aliases: getCertificateAliases( aliases )
    },
    origins,
    description: getDescription({ namespace, environment, edge })
  };

  const yaml = await renderCloudFrontTemplate( options );
  log( `starting deployment of cloudfront distribution ${ namespace } ...` );
  await cloudformation.deployStack({
    name: getStackName( config ),
    template: yaml
  });
  log( `cloudfront distribution ${ namespace } deployment complete!` );
};

const teardown = async function ( config ) {
  log( `starting teardown of cloudfront distribution ${ config.namespace } ...` );
  const name = getStackName( config );
  await cloudformation.deleteStack( name );
  log( `cloudfront distribution ${ config.namespace } teardown complete!` );
};

const invalidate = async function ( config ) {
  const distributions = await cloudfront.listDistributions();
  const invalidatedIds = new Set();

  for ( const alias of getAliases( config.edge.aliases ) ) {
    const distribution = distributions.find( item => item.aliases.includes( alias.domain ) );
    if ( !distribution ) {
      throw new Error( `CloudFront distribution not found for domain [ ${ alias.domain } ]` );
    }

    if ( !invalidatedIds.has( distribution.id ) ) {
      log( `starting cache invalidation for ${ alias.domain } (${ distribution.id }) ...` );
      await cloudfront.invalidatePaths({
        distributionId: distribution.id,
        paths: [ "/*" ]
      });
      invalidatedIds.add( distribution.id );
    }
  }
};

export {
  deploy,
  teardown,
  invalidate
};
