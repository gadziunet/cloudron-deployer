Cloudron Deployer deploys Docker images of your own apps to one or more Cloudron servers.

### Features

* Login with Cloudron (OIDC) - no extra passwords
* List of your repositories with their tags and container images
* Deploy (`cloudron update`) or install (`cloudron install`) a chosen tag on a chosen server
* Several Cloudron servers, each marked as test or production (production asks for confirmation)
* Live deploy log and deploy history
* Registry credentials synced to your Cloudron servers automatically
* Expiry warnings for API tokens

Every app you deploy needs a `CloudronManifest.json` in its repository.

Useful when your CI cannot reach your Cloudron servers (for example a server in another VLAN):
CI only builds and pushes the image, deploys are done from here.
