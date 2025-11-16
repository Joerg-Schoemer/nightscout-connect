const {interpret} = require('xstate');

const axios = require('axios');
const builder = require('../lib/builder');
const sources = require('../lib/sources');
const outputs = require('../lib/outputs');

function sidecarLoop (inputParams, outputParams, argv) {

  const output = outputs(outputParams)(outputParams, axios);
  const make = builder({output: output});

  console.log("INPUT PARAMS", inputParams);
  const driver = sources(inputParams);
  const validated = driver.validate(argv)
  if (!validated.ok) {
    validated.errors.forEach((item) => {
      console.log(item);
    });
  }

  driver(validated.config, axios).generate_driver(make)

  return make();
}

function main (argv) {
  const outputParameters = {name: 'nightscout', url: argv.nightscoutEndpoint, apiSecret: argv.apiSecret};
  const inputParameters = {kind: argv.source};

  const things = sidecarLoop(inputParameters, outputParameters, argv);
  const actor = interpret(things);
  actor.start();
  actor.send({type: 'START'});
  setTimeout(() => {
    actor.send({type: 'STOP'});
  }, 60000 * 5);
}


module.exports.command = 'forever [hint]';
module.exports.describe = 'Runs as a background server forever.'
module.exports.builder = (yargs) => yargs.option('source', { alias: 'hint', describe: 'source input', default: 'default', choices: Object.keys(sources.kinds)})
module.exports.handler = main;
