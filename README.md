# actions-tunnel

[![Test](https://github.com/dblock/actions-tunnel/actions/workflows/test.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/test.yml) [![Lint](https://github.com/dblock/actions-tunnel/actions/workflows/lint.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/lint.yml) [![Package](https://github.com/dblock/actions-tunnel/actions/workflows/package.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/package.yml)

Share a few TCP services between the jobs of a workflow run, with no account, no secrets and TLS.

GitHub Actions jobs accept no inbound connections. This project puts a service that one job runs, such as a database or a cache, behind a public tunnel and a gate that lets in only the jobs of the same run. The other jobs reach it on a local port.

## Installation

Not implemented yet. The package and the two actions, `host` and `join`, arrive in the next pull requests.

## Usage

Not implemented yet.

## Contributing

See [CONTRIBUTING](CONTRIBUTING.md), [DESIGN](DESIGN.md), [RELEASING](RELEASING.md), [SECURITY](SECURITY.md) and the [CHANGELOG](CHANGELOG.md).

## License

See the [MIT license](LICENSE).
