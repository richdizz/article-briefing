import os
from typing import Optional

from azure.cosmos import CosmosClient, ContainerProxy, PartitionKey
from azure.identity import DefaultAzureCredential

_container: Optional[ContainerProxy] = None


def get_container() -> ContainerProxy:
    global _container
    if _container is None:
        # Prefer AAD token auth (works when key-based auth is disabled on the account).
        # Fall back to the account key only if COSMOS_KEY is explicitly set.
        key = os.environ.get("COSMOS_KEY", "").strip()
        credential = key if key else DefaultAzureCredential()
        client = CosmosClient(
            url=os.environ["COSMOS_ENDPOINT"],
            credential=credential,
        )
        database = client.create_database_if_not_exists(
            id=os.environ.get("COSMOS_DATABASE", "articlebriefing")
        )
        _container = database.create_container_if_not_exists(
            id=os.environ.get("COSMOS_CONTAINER", "carts"),
            partition_key=PartitionKey(path="/id"),
        )
    return _container
